/**
 * P2-2 v1 signed contract (spec v2.2 §4.2 L662 required field, L700 number|null):
 * protect_pass_rate_30d is present and always null. Signed USD prices use
 * operator-tagged listings only. Inference-only buckets stay unsigned.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { getTableName } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { resetResponseSigningCacheForTests } from "@/lib/signing/response-signature";
import { loadBucketAggregate } from "@/lib/price-reference/query";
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
const NETWORK = "eip155:8453";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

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

function listing(id: string, url: string, description: string | null): Listing {
  return {
    id,
    resourceUrl: url,
    description,
    network: NETWORK,
    status: "active",
    lastSeenAt: NOW,
    delistedAt: null,
    firstSeenAt: new Date("2026-11-01T00:00:00.000Z"),
  };
}

function purchase(endpointId: string) {
  return {
    endpointId,
    status: "settled",
    httpStatusPaid: 200,
    payloadNonEmpty: true,
    amountUnits: "1000000",
    network: NETWORK,
    asset: USDC,
    attemptedAt: NOW,
  };
}

function qualifiedFails(origin: string): {
  protectRows: ProtectOutcomeRow[];
  payerByUnitKey: Map<string, { payerKey: string | null; unresolved: boolean; amountAtomic: bigint }>;
} {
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
    origin,
    receiver: `0x${"cd".repeat(20)}`,
    chain: NETWORK,
  }));
  const payerByUnitKey = new Map(
    protectRows.map((row, i) => [
      normalizedUnitKey(row.paymentInfoHash, row.itemIndex),
      { payerKey: `payer-${i}`, unresolved: false, amountAtomic: 1_000_000n },
    ]),
  );
  return { protectRows, payerByUnitKey };
}

test("signed snapshot keeps protect_pass_rate_30d null even when Protect outcomes qualify", () => {
  const endpoints = Array.from({ length: 10 }, (_, i) =>
    listing(`w${i}`, `https://pure.example/v1/weather/${i}`, "weather"),
  );
  const tagsByEndpoint = new Map<string, Set<CapabilityTag>>(
    endpoints.map((e) => [e.id, new Set<CapabilityTag>(["weather"])]),
  );
  const { protectRows, payerByUnitKey } = qualifiedFails("https://pure.example");
  const body = priceReferenceUnsignedFromSnapshot({
    input: { use_bucket: "weather", network: null },
    now: NOW,
    endpoints,
    exclusivityEndpoints: endpoints,
    tagsByEndpoint,
    inferUntagged: true,
    tagsReadFor: new Set(endpoints.map((e) => e.id)),
    purchaseRows: endpoints.map((e) => purchase(e.id)),
    protectRows,
    affiliatedLists: verifiedEmptyAffiliatedListsState(),
    payerByUnitKey,
  });
  assert.equal(body.status, "ok");
  assert.equal(body.price_usd?.median, "1.000000");
  assert.equal(body.protect_pass_rate_30d, null);
});

test("inference-only listings do not produce a signed USD price", () => {
  const endpoints = Array.from({ length: 10 }, (_, i) =>
    listing(`r${i}`, `https://v${i}.example/api/runtime/status`, null),
  );
  const body = priceReferenceUnsignedFromSnapshot({
    input: { use_bucket: "code-exec", network: null },
    now: NOW,
    endpoints,
    exclusivityEndpoints: endpoints,
    tagsByEndpoint: new Map(),
    inferUntagged: true,
    purchaseRows: endpoints.map((e) => purchase(e.id)),
    protectRows: [],
    affiliatedLists: verifiedEmptyAffiliatedListsState(),
    payerByUnitKey: new Map(),
  });
  assert.equal(body.status, "insufficient_sample");
  assert.equal(body.price_usd, null);
  assert.equal(body.listings_n, 0);
  assert.equal(body.protect_pass_rate_30d, null);
});

test("signed USD price uses operator-tagged listings and ignores inferred siblings", () => {
  const tagged = Array.from({ length: 10 }, (_, i) =>
    listing(`t${i}`, `https://tagged.example/v1/item/${i}`, "misc"),
  );
  const inferred = Array.from({ length: 10 }, (_, i) =>
    listing(`i${i}`, `https://guess-${i}.example/v1/weather/forecast`, "weather"),
  );
  const tagsByEndpoint = new Map<string, Set<CapabilityTag>>(
    tagged.map((e) => [e.id, new Set<CapabilityTag>(["weather"])]),
  );
  const purchases = [
    ...tagged.map((e) => purchase(e.id)),
    ...inferred.map((e) => ({ ...purchase(e.id), amountUnits: "9000000" })),
  ];
  const body = priceReferenceUnsignedFromSnapshot({
    input: { use_bucket: "weather", network: null },
    now: NOW,
    endpoints: [...tagged, ...inferred],
    exclusivityEndpoints: [...tagged, ...inferred],
    tagsByEndpoint,
    inferUntagged: true,
    tagsReadFor: new Set([...tagged, ...inferred].map((e) => e.id)),
    purchaseRows: purchases,
    protectRows: [],
    affiliatedLists: verifiedEmptyAffiliatedListsState(),
    payerByUnitKey: new Map(),
  });
  assert.equal(body.status, "ok");
  assert.equal(body.listings_n, 10);
  assert.equal(body.price_usd?.median, "1.000000");
  assert.equal(body.protect_pass_rate_30d, null);
});

test("loadBucketAggregate filters listings by operator tag and does not LIKE-scan origins", async () => {
  installTestKey();
  const tagged = Array.from({ length: 10 }, (_, i) =>
    listing(`w${i}`, `https://shop.example/v1/weather/${i}`, "weather"),
  );
  const untagged = listing("u0", "https://other.example/v1/weather/forecast", "weather");
  const listings = [...tagged, untagged];
  const tags = tagged.map((e) => ({ endpointId: e.id, useBucket: "weather" }));
  const purchases = tagged.map((e) => purchase(e.id));
  const seenSql: string[] = [];
  const queried: string[] = [];
  const db = {
    select() {
      return {
        from(table: unknown) {
          const name = getTableName(table as never);
          queried.push(name);
          return {
            where: async (condition: unknown) => {
              const q = sqlOf(condition);
              seenSql.push(`${name} ${q.sql} ${q.params.join(",")}`);
              if (name === getTableName(x402EndpointCapabilityTags)) {
                const bucket = q.params.find((p) => p === "weather");
                if (bucket) return tags;
                const ids = q.params.filter((p): p is string => typeof p === "string");
                return tags.filter((t) => ids.includes(t.endpointId));
              }
              if (name === getTableName(x402Endpoints)) {
                if (q.sql.toLowerCase().includes("like")) return listings;
                const ids = q.params.filter((p): p is string => typeof p === "string" && p.startsWith("w"));
                if (ids.length > 0) return tagged.filter((row) => ids.includes(row.id));
                return listings;
              }
              if (name === getTableName(x402L1Purchases)) return purchases;
              if (name === getTableName(protectOutcomes)) return [];
              return [];
            },
          };
        },
      };
    },
    execute: async () => [],
  };
  const body = await loadBucketAggregate(db as never, { use_bucket: "weather", network: null }, NOW);
  assert.ok(body);
  assert.equal(body!.status, "ok");
  assert.equal(body!.listings_n, 10);
  assert.equal(body!.price_usd?.median, "1.000000");
  assert.equal(body!.protect_pass_rate_30d, null);
  assert.equal(queried.includes(getTableName(protectOutcomes)), false);
  assert.equal(
    seenSql.some((s) => s.toLowerCase().includes("like")),
    false,
  );
  assert.equal(
    seenSql.some((s) => s.includes(getTableName(x402EndpointCapabilityTags)) && s.includes("weather")),
    true,
  );
});

test("null status listings stay out of signed cohort and purchase roll-up", () => {
  const active = listing("active-1", "https://vendor.example/v1/weather/a", "weather");
  const untaggedStatus = {
    ...listing("null-status", "https://vendor.example/v1/weather/n", "weather"),
    status: null as unknown as string,
  };
  const tagsByEndpoint = new Map<string, Set<CapabilityTag>>([
    [active.id, new Set<CapabilityTag>(["weather"])],
    [untaggedStatus.id, new Set<CapabilityTag>(["weather"])],
  ]);
  const body = priceReferenceUnsignedFromSnapshot({
    input: { use_bucket: "weather", network: null },
    now: NOW,
    endpoints: [active, untaggedStatus],
    exclusivityEndpoints: [active, untaggedStatus],
    tagsByEndpoint,
    inferUntagged: false,
    purchaseRows: [purchase(active.id), purchase(untaggedStatus.id)],
    protectRows: [],
    affiliatedLists: verifiedEmptyAffiliatedListsState(),
    payerByUnitKey: new Map(),
  });
  assert.equal(body.listings_n, 1);
  assert.equal(body.distinct_settled_30d, 1);
});
