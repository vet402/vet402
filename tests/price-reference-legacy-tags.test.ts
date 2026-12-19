/**
 * Out-of-window same-origin listings must have operator tags read before
 * exclusive / Protect assignment. Unread tags fail closed (no URL inference).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { getTableName } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { resetResponseSigningCacheForTests } from "@/lib/signing/response-signature";
import { loadBucketAggregate } from "@/lib/price-reference/query";
import { loadSignedPriceReference } from "@/lib/price-reference/handle";
import {
  listingMatchesUseBucket,
  originsExclusiveToUseBucket,
} from "@/lib/price-reference/bucket-membership";
import { priceReferenceUnsignedFromSnapshot } from "@/lib/price-reference/snapshot";
import { verifiedEmptyAffiliatedListsState } from "@/lib/protect/affiliated-lists";
import { normalizedUnitKey } from "@/lib/protect/outcome-report";
import type { ProtectOutcomeRow } from "@/lib/protect/evidence";
import type { CapabilityTag } from "@/lib/discovery/capability-tags";
import {
  protectOutcomes,
  x402EndpointCapabilityTags,
  x402Endpoints,
  x402L1Purchases,
} from "@/lib/db/schema";

const dialect = new PgDialect();
const NOW = new Date("2026-12-19T00:00:00.000Z");
const SINCE = new Date(NOW.getTime() - 30 * 86_400_000);
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const ORIGIN = "https://shop.example";
const NETWORK = "eip155:8453";

function installTestKey() {
  const { privateKey } = generateKeyPairSync("ed25519");
  process.env.VET402_RESPONSE_SIGNING_KEY = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  resetResponseSigningCacheForTests();
}

function sqlOf(condition: unknown): { sql: string; params: unknown[] } {
  if (!condition) return { sql: "", params: [] };
  try {
    return dialect.sqlToQuery(condition as never);
  } catch {
    return { sql: "", params: [] };
  }
}

type Listing = {
  id: string;
  resourceUrl: string;
  description: string | null;
  network: string | null;
  status: string;
  lastSeenAt: Date | null;
  delistedAt: Date | null;
  firstSeenAt: Date | null;
};

function weatherActive(id: string, path: string): Listing {
  return {
    id,
    resourceUrl: `${ORIGIN}${path}`,
    description: null,
    network: NETWORK,
    status: "active",
    lastSeenAt: NOW,
    delistedAt: null,
    firstSeenAt: new Date("2026-11-01T00:00:00.000Z"),
  };
}

function legacyTagged(): Listing {
  return {
    id: "legacy",
    resourceUrl: `${ORIGIN}/v1/weather/legacy`,
    description: null,
    network: NETWORK,
    status: "delisted",
    lastSeenAt: new Date("2024-01-01T00:00:00.000Z"),
    delistedAt: new Date("2024-01-01T00:00:00.000Z"),
    firstSeenAt: new Date("2024-01-01T00:00:00.000Z"),
  };
}

function inFirstSelectWindow(row: Listing): boolean {
  if (row.status === "active") return true;
  if (row.lastSeenAt && row.lastSeenAt >= SINCE && row.lastSeenAt <= NOW) return true;
  if (row.delistedAt && row.delistedAt >= SINCE && row.delistedAt <= NOW) return true;
  if (row.lastSeenAt == null && row.delistedAt == null) return true;
  return false;
}

function productionLikeDb(opts: {
  listings: Listing[];
  tags: { endpointId: string; useBucket: string }[];
  purchases: Record<string, unknown>[];
  protect: Record<string, unknown>[];
  tagReadIds?: string[][];
  extraTagThrows?: unknown;
}) {
  return {
    select() {
      return {
        from(table: unknown) {
          const name = getTableName(table as never);
          return {
            where: async (condition: unknown) => {
              const q = sqlOf(condition);
              if (name === getTableName(x402Endpoints)) {
                if (q.sql.toLowerCase().includes("like")) {
                  return opts.listings.filter((r) => r.resourceUrl.startsWith(ORIGIN));
                }
                const ids = q.params.filter((p): p is string => typeof p === "string" && opts.listings.some((r) => r.id === p));
                if (ids.length > 0) return opts.listings.filter((r) => ids.includes(r.id));
                return opts.listings.filter(inFirstSelectWindow);
              }
              if (name === getTableName(x402EndpointCapabilityTags)) {
                if (q.params.includes("weather")) {
                  const rows = opts.tags.filter((t) => t.useBucket === "weather");
                  opts.tagReadIds?.push(rows.map((t) => t.endpointId));
                  return rows;
                }
                const ids = q.params.filter((p): p is string => typeof p === "string");
                opts.tagReadIds?.push(ids);
                if (opts.extraTagThrows && ids.includes("legacy")) throw opts.extraTagThrows;
                return opts.tags.filter((t) => ids.includes(t.endpointId));
              }
              if (name === getTableName(x402L1Purchases)) return opts.purchases;
              if (name === getTableName(protectOutcomes)) return opts.protect;
              return [];
            },
          };
        },
      };
    },
    execute: async () =>
      opts.protect.map((row, i) => ({
        payment_info_hash: row.paymentInfoHash,
        item_index: row.itemIndex,
        payer_key: `payer-${i}`,
        resolution: "resolved",
        amount: row.amount,
      })),
  };
}

function reviewFixture() {
  const listings = [
    ...Array.from({ length: 10 }, (_, i) => weatherActive(`w${i}`, `/w/${i}`)),
    legacyTagged(),
  ];
  const tags = [
    ...Array.from({ length: 10 }, (_, i) => ({ endpointId: `w${i}`, useBucket: "weather" })),
    { endpointId: "legacy", useBucket: "translation" },
  ];
  const purchases = Array.from({ length: 10 }, (_, i) => ({
    endpointId: `w${i}`,
    status: "settled",
    httpStatusPaid: 200,
    payloadNonEmpty: true,
    amountUnits: "1000000",
    network: NETWORK,
    asset: USDC,
    attemptedAt: NOW,
  }));
  const protect = [0, 1, 2].map((i) => ({
    idempotencyKey: `0x${String(i).repeat(64)}`,
    paymentInfoHash: `0x${String(i + 3).repeat(64)}`,
    itemIndex: 0,
    lane: "lite",
    amount: "1000000",
    verdict: "fail",
    reasonCodes: [],
    captureTxHash: null,
    voidTxHash: null,
    decidedAt: new Date("2026-12-10T00:00:00.000Z"),
    affiliated: false,
    origin: ORIGIN,
    receiver: `0x${"cd".repeat(20)}`,
    chain: NETWORK,
  }));
  return { listings, tags, purchases, protect };
}

test("review high1: legacy translation tag keeps protect_pass_rate_30d null", async () => {
  installTestKey();
  const fixture = reviewFixture();
  const tagReadIds: string[][] = [];
  const db = productionLikeDb({ ...fixture, tagReadIds });
  const body = await loadBucketAggregate(db as never, { use_bucket: "weather", network: null }, NOW);
  assert.ok(body);
  assert.equal(body!.status, "ok");
  assert.equal(body!.listings_n, 10);
  assert.equal(body!.price_usd?.median, "1.000000");
  assert.equal(tagReadIds.some((ids) => ids.includes("legacy")), false);
  assert.equal(body!.protect_pass_rate_30d, null);
});

test("unread extra listing tags do not fall through to URL inference", () => {
  const listings = [
    weatherActive("w0", "/w/0"),
    legacyTagged(),
  ];
  const tags = new Map<string, Set<CapabilityTag>>([["w0", new Set<CapabilityTag>(["weather"])]]);
  const tagsReadFor = new Set(["w0"]);
  assert.equal(
    listingMatchesUseBucket(listings[1]!, "weather", tags, { inferUntagged: true, tagsReadFor }),
    false,
  );
  const exclusive = originsExclusiveToUseBucket(listings, "weather", tags, {
    inferUntagged: true,
    tagsReadFor,
  });
  assert.equal(exclusive.has(ORIGIN), false);
});

test("unread extra listing keeps signed protect_pass_rate_30d null", () => {
  const endpoints = Array.from({ length: 10 }, (_, i) => weatherActive(`w${i}`, `/w/${i}`));
  const legacy = legacyTagged();
  const tagsByEndpoint = new Map<string, Set<CapabilityTag>>(
    endpoints.map((e) => [e.id, new Set<CapabilityTag>(["weather"])]),
  );
  const purchases = endpoints.map((e) => ({
    endpointId: e.id,
    status: "settled",
    httpStatusPaid: 200,
    payloadNonEmpty: true,
    amountUnits: "1000000",
    network: NETWORK,
    asset: USDC,
    attemptedAt: NOW,
  }));
  const protectRows: ProtectOutcomeRow[] = [0, 1, 2].map((i) => ({
    idempotencyKey: `0x${String(i).repeat(64)}`,
    paymentInfoHash: `0x${String(i + 3).repeat(64)}`,
    itemIndex: 0,
    lane: "lite",
    amount: "1000000",
    verdict: "fail",
    reasonCodes: [],
    captureTxHash: null,
    voidTxHash: null,
    decidedAt: "2026-12-10T00:00:00.000Z",
    affiliated: false,
    origin: ORIGIN,
    receiver: `0x${"cd".repeat(20)}`,
    chain: NETWORK,
  }));
  const payerByUnitKey = new Map(
    protectRows.map((row, i) => [
      normalizedUnitKey(row.paymentInfoHash, row.itemIndex),
      { payerKey: `payer-${i}`, unresolved: false, amountAtomic: 1_000_000n },
    ]),
  );
  const body = priceReferenceUnsignedFromSnapshot({
    input: { use_bucket: "weather", network: null },
    now: NOW,
    endpoints,
    exclusivityEndpoints: [...endpoints, legacy],
    tagsByEndpoint,
    inferUntagged: true,
    tagsReadFor: new Set(endpoints.map((e) => e.id)),
    purchaseRows: purchases,
    protectRows,
    affiliatedLists: verifiedEmptyAffiliatedListsState(),
    payerByUnitKey,
  });
  assert.equal(body.status, "ok");
  assert.equal(body.protect_pass_rate_30d, null);
});

test("cohort tag read failure does not return signed 200", async () => {
  installTestKey();
  const fixture = reviewFixture();
  const db = {
    select() {
      return {
        from(table: unknown) {
          const name = getTableName(table as never);
          return {
            where: async (condition: unknown) => {
              const q = sqlOf(condition);
              if (name === getTableName(x402EndpointCapabilityTags)) {
                if (q.params.includes("weather")) {
                  return fixture.tags.filter((t) => t.useBucket === "weather");
                }
                throw Object.assign(new Error("permission denied"), { code: "42501" });
              }
              if (name === getTableName(x402Endpoints)) return fixture.listings.filter((r) => r.status === "active");
              if (name === getTableName(x402L1Purchases)) return fixture.purchases;
              return [];
            },
          };
        },
      };
    },
    execute: async () => [],
  };
  const result = await loadSignedPriceReference(db as never, { use_bucket: "weather", network: null });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, "temporarily_unavailable");
});
