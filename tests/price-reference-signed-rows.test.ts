/**
 * Table-driven signed-row rules for get_price_reference (spec v2.2 §4.2).
 *
 * §4.2 states use_bucket vocabulary, unit conversion, k-anonymity floors,
 * and the signed payload fields. It does not spell listing status, unique
 * use attribution, payer bias, or median weight. Those signed-value rules
 * are fail-closed here: a row whose bucket cannot be named uniquely is
 * omitted, and origin exclusivity uses every listing that existed on the
 * origin in the last 30 days, regardless of status.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { getTableName } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { resetResponseSigningCacheForTests } from "@/lib/signing/response-signature";
import { loadBucketAggregate } from "@/lib/price-reference/query";
import { loadSignedPriceReference } from "@/lib/price-reference/handle";
import { buildBucketAggregate } from "@/lib/price-reference/aggregate";
import { usdPercentiles } from "@/lib/price-reference/percentile";
import {
  endpointsForPriceCohort,
  listingExistedInWindow,
  matchesBucket,
  originsExclusiveToUseBucket,
} from "@/lib/price-reference/bucket-membership";
import { protectStatsForPriceReference } from "@/lib/price-reference/protect-bucket";
import { verifiedEmptyAffiliatedListsState } from "@/lib/protect/affiliated-lists";
import type { ProtectOutcomeRow } from "@/lib/protect/evidence";
import { normalizedUnitKey } from "@/lib/protect/outcome-report";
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

function installTestKey() {
  const { privateKey } = generateKeyPairSync("ed25519");
  const der = privateKey.export({ format: "der", type: "pkcs8" });
  process.env.VET402_RESPONSE_SIGNING_KEY = der.toString("base64");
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

type Purchase = {
  endpointId: string;
  status: string;
  httpStatusPaid: number | null;
  payloadNonEmpty: boolean | null;
  amountUnits: string;
  network: string;
  asset: string;
  attemptedAt: Date;
};

function weatherListing(id: string, origin: string, path: string, status = "active"): Listing {
  return {
    id,
    resourceUrl: `${origin}${path}`,
    description: "weather",
    network: "eip155:8453",
    status,
    lastSeenAt: status === "active" ? NOW : new Date("2026-12-10T00:00:00.000Z"),
    delistedAt: status === "active" ? null : new Date("2026-12-10T00:00:00.000Z"),
    firstSeenAt: new Date("2026-11-01T00:00:00.000Z"),
  };
}

function settledPurchase(endpointId: string, amountUnits = "1000000"): Purchase {
  return {
    endpointId,
    status: "settled",
    httpStatusPaid: 200,
    payloadNonEmpty: true,
    amountUnits,
    network: "eip155:8453",
    asset: USDC,
    attemptedAt: NOW,
  };
}

function usdPurchase(endpointId: string, amountMicro: bigint) {
  return {
    endpointId,
    status: "settled" as const,
    httpStatusPaid: 200,
    payloadNonEmpty: true,
    amountMicro,
    eurcMicro: null,
  };
}

function mockDb(opts: {
  listings: Listing[];
  tags?: { endpointId: string; useBucket: string }[];
  purchases?: Purchase[];
  protect?: Record<string, unknown>[];
  protectThrows?: boolean;
  queried?: string[];
}) {
  const queried = opts.queried ?? [];
  return {
    select() {
      return {
        from(table: unknown) {
          const name = getTableName(table as never);
          queried.push(name);
          return {
            where: async (condition: unknown) => {
              const q = sqlOf(condition);
              if (name === getTableName(x402Endpoints)) {
                const ids = q.params.filter((p): p is string => typeof p === "string" && opts.listings.some((r) => r.id === p));
                if (ids.length > 0) return opts.listings.filter((r) => ids.includes(r.id));
                const activeOnly =
                  q.sql.includes('"status" = $1') &&
                  q.params[0] === "active" &&
                  !q.sql.includes("last_seen_at") &&
                  !q.sql.includes("delisted_at");
                return activeOnly ? opts.listings.filter((r) => r.status === "active") : opts.listings;
              }
              if (name === getTableName(x402EndpointCapabilityTags)) {
                const tags = opts.tags ?? [];
                if (q.params.includes("weather") || q.params.some((p) => typeof p === "string" && tags.some((t) => t.useBucket === p))) {
                  const bucket = q.params.find((p) => typeof p === "string" && tags.some((t) => t.useBucket === p));
                  if (typeof bucket === "string") return tags.filter((t) => t.useBucket === bucket);
                }
                const ids = q.params.filter((p): p is string => typeof p === "string");
                if (ids.length > 0) return tags.filter((t) => ids.includes(t.endpointId));
                return tags;
              }
              if (name === getTableName(x402L1Purchases)) {
                return opts.purchases ?? [];
              }
              if (name === getTableName(protectOutcomes)) {
                if (opts.protectThrows) throw new Error("protect read failed");
                return opts.protect ?? [];
              }
              return [];
            },
          };
        },
      };
    },
    execute: async () => [],
  };
}

const SAMPLE_FLOOR_ROWS = [
  {
    id: "R-floor-listings",
    listings_n: 2,
    distinct_settled_30d: 15,
    distinct_settled_usd_30d: 15,
    wantStatus: "insufficient_sample",
    wantPrice: null,
  },
  {
    id: "R-floor-distinct",
    listings_n: 4,
    distinct_settled_30d: 9,
    distinct_settled_usd_30d: 9,
    wantStatus: "insufficient_sample",
    wantPrice: null,
  },
  {
    id: "R-floor-usd",
    listings_n: 4,
    distinct_settled_30d: 10,
    distinct_settled_usd_30d: 9,
    wantStatus: "insufficient_sample",
    wantPrice: null,
  },
  {
    id: "R-floor-ok",
    listings_n: 3,
    distinct_settled_30d: 10,
    distinct_settled_usd_30d: 10,
    wantStatus: "ok",
    wantPrice: "1.000000",
  },
] as const;

test("table: §4.2 sample floors mask signed price fields", () => {
  for (const row of SAMPLE_FLOOR_ROWS) {
    const purchases = Array.from({ length: Math.max(row.distinct_settled_usd_30d, 1) }, (_, i) =>
      usdPurchase(`e${i}`, 1_000_000n),
    );
    const out = buildBucketAggregate({
      input: { use_bucket: "weather", network: null },
      listings_n: row.listings_n,
      distinct_settled_30d: row.distinct_settled_30d,
      distinct_settled_usd_30d: row.distinct_settled_usd_30d,
      purchases,
      protectPass: 3,
      protectFail: 0,
      protectRatePublishable: true,
    });
    assert.equal(out.status, row.wantStatus, row.id);
    if (row.wantPrice === null) {
      assert.equal(out.price_usd, null, row.id);
      assert.equal(out.effective_price_median_usd, null, row.id);
      assert.equal(out.delivered_per_dollar, null, row.id);
      assert.equal(out.protect_pass_rate_30d, null, row.id);
    } else {
      assert.equal(out.price_usd?.median, row.wantPrice, row.id);
    }
  }
});

const ATTRIBUTION_ROWS = [
  {
    id: "R-attr-unique-weather",
    tags: new Map<string, Set<CapabilityTag>>(),
    listing: { id: "w1", resourceUrl: "https://pure.example/v1/weather", description: "weather" },
    bucket: "weather" as const,
    want: false,
  },
  {
    id: "R-attr-other-use",
    tags: new Map<string, Set<CapabilityTag>>(),
    listing: { id: "t1", resourceUrl: "https://pure.example/v1/translate", description: "translation API" },
    bucket: "weather" as const,
    want: false,
  },
  {
    id: "R-attr-dual-tag",
    tags: new Map<string, Set<CapabilityTag>>([
      ["d1", new Set<CapabilityTag>(["weather", "translation"])],
    ]),
    listing: { id: "d1", resourceUrl: "https://pure.example/v1/weather", description: "weather" },
    bucket: "weather" as const,
    want: true,
  },
  {
    id: "R-attr-unknown-tag",
    tags: new Map<string, Set<string>>([["u1", new Set(["not-a-vocab-tag"])]]) as unknown as Map<
      string,
      Set<CapabilityTag>
    >,
    listing: { id: "u1", resourceUrl: "https://pure.example/v1/weather", description: "weather" },
    bucket: "weather" as const,
    want: false,
  },
  {
    id: "R-attr-valid-plus-unknown-tag",
    tags: new Map<string, Set<string>>([["b1", new Set(["weather", "weathr"])]]) as unknown as Map<
      string,
      Set<CapabilityTag>
    >,
    listing: { id: "b1", resourceUrl: "https://pure.example/v1/weather", description: "weather" },
    bucket: "weather" as const,
    want: true,
  },
  {
    id: "R-attr-unclassified",
    tags: new Map<string, Set<CapabilityTag>>(),
    listing: { id: "x1", resourceUrl: "https://pure.example/v1/hello", description: "hello" },
    bucket: "weather" as const,
    want: false,
  },
] as const;

test("table: unique use attribution is required before a listing is counted", () => {
  for (const row of ATTRIBUTION_ROWS) {
    assert.equal(matchesBucket(row.listing, row.bucket, row.tags), row.want, row.id);
  }
});

const WINDOW_ROWS = [
  {
    id: "R-status-active",
    listing: { status: "active", lastSeenAt: NOW, delistedAt: null, firstSeenAt: SINCE },
    want: true,
  },
  {
    id: "R-status-delisted-in-window",
    listing: {
      status: "delisted",
      lastSeenAt: new Date("2026-12-10T00:00:00.000Z"),
      delistedAt: new Date("2026-12-10T00:00:00.000Z"),
      firstSeenAt: new Date("2026-11-01T00:00:00.000Z"),
    },
    want: true,
  },
  {
    id: "R-status-delisted-before-window",
    listing: {
      status: "delisted",
      lastSeenAt: new Date("2026-10-01T00:00:00.000Z"),
      delistedAt: new Date("2026-10-01T00:00:00.000Z"),
      firstSeenAt: new Date("2026-09-01T00:00:00.000Z"),
    },
    want: false,
  },
  {
    id: "R-status-unknown-timestamps",
    listing: { status: "delisted", lastSeenAt: null, delistedAt: null, firstSeenAt: null },
    want: true,
  },
] as const;

test("table: exclusivity window keeps listings that existed in the last 30 days", () => {
  for (const row of WINDOW_ROWS) {
    assert.equal(listingExistedInWindow(row.listing, SINCE, NOW), row.want, row.id);
  }
});

test("table: R-status-delisted-other-use drops origin from exclusive set", () => {
  const tags = new Map<string, Set<CapabilityTag>>();
  const endpoints = [
    weatherListing("w1", "https://shop.example", "/v1/weather"),
    weatherListing("t1", "https://shop.example", "/v1/translate", "delisted"),
    weatherListing("w2", "https://pure.example", "/v1/weather"),
  ];
  endpoints[1]!.description = "translation API";
  const exclusive = originsExclusiveToUseBucket(endpoints, "weather", tags);
  assert.equal(exclusive.has("https://shop.example"), false);
  assert.equal(exclusive.has("https://pure.example"), false);
});

test("table: R-price-cohort stays listing-level when origin is mixed", () => {
  const tags = new Map<string, Set<CapabilityTag>>();
  const endpoints = [
    weatherListing("w1", "https://shop.example", "/v1/weather"),
    weatherListing("t1", "https://shop.example", "/v1/translate", "delisted"),
  ];
  endpoints[1]!.description = "translation API";
  const cohort = endpointsForPriceCohort(
    endpoints.filter((e) => e.status === "active"),
    "weather",
    tags,
    null,
  );
  assert.equal(cohort.length, 0);
});

test("table: R-payer-bias single payer cannot publish protect_pass_rate", () => {
  const affiliated = verifiedEmptyAffiliatedListsState();
  const rows: ProtectOutcomeRow[] = [0, 1, 2].map((i) => ({
    idempotencyKey: `0x${String(i).repeat(64)}`,
    paymentInfoHash: `0x${String(i + 1).repeat(64)}`,
    itemIndex: 0,
    lane: "lite",
    amount: "1",
    verdict: "fail",
    reasonCodes: [],
    captureTxHash: null,
    voidTxHash: null,
    decidedAt: "2026-12-10T00:00:00.000Z",
    affiliated: false,
    origin: "https://pure.example",
    receiver: `0x${"cd".repeat(20)}`,
    chain: "eip155:8453",
  }));
  const payerByUnitKey = new Map(
    rows.map((r) => {
      const unitKey = normalizedUnitKey(r.paymentInfoHash, r.itemIndex);
      return [unitKey, { payerKey: "payer-a", unresolved: false, amountAtomic: 1n }] as const;
    }),
  );
  const stats = protectStatsForPriceReference(rows, affiliated, payerByUnitKey, NOW);
  assert.equal(stats.protectRatePublishable, false);
});

test("table: R-median-weight one listing one vote, extra purchases do not pull median", () => {
  const purchases = [
    ...Array.from({ length: 10 }, (_, i) => usdPurchase(`e${i}`, 5_000_000n)),
    ...Array.from({ length: 100 }, () => usdPurchase("e0", 10_000n)),
  ];
  const out = buildBucketAggregate({
    input: { use_bucket: "weather", network: null },
    listings_n: 10,
    distinct_settled_30d: 10,
    distinct_settled_usd_30d: 10,
    purchases,
    protectPass: 0,
    protectFail: 0,
  });
  assert.equal(out.status, "ok");
  assert.equal(out.price_usd?.median, "5.000000");
});

test("table: R-median-bigint interpolates without IEEE Number drift", () => {
  const band = usdPercentiles([9007199254740993n, 9007199254740997n]);
  assert.ok(band);
  assert.equal(band!.median, "9007199254.740995");
});

test("table: R-high-delisted-other-use does not load mixed-origin Protect rows", async () => {
  installTestKey();
  const listings: Listing[] = [
    ...Array.from({ length: 10 }, (_, i) => weatherListing(`w${i}`, "https://shop.example", `/v1/weather/${i}`)),
    weatherListing("t1", "https://shop.example", "/v1/translate", "delisted"),
  ];
  listings[10]!.description = "translation API";
  const purchases = listings.filter((l) => l.status === "active").map((l) => settledPurchase(l.id));
  const queried: string[] = [];
  const db = mockDb({
    listings,
    tags: listings.filter((l) => l.status === "active").map((l) => ({ endpointId: l.id, useBucket: "weather" })),
    purchases,
    protect: [0, 1, 2].map((i) => ({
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
      origin: "https://shop.example",
      receiver: `0x${"cd".repeat(20)}`,
      chain: "eip155:8453",
    })),
    queried,
  });
  const body = await loadBucketAggregate(db as never, { use_bucket: "weather", network: "eip155:8453" }, NOW);
  assert.ok(body);
  assert.equal(body!.status, "ok");
  assert.equal(body!.listings_n, 10);
  assert.equal(queried.includes(getTableName(protectOutcomes)), false);
  assert.equal(body!.protect_pass_rate_30d, null);
});

test("table: exclusivity origin lookup does not use a prefix LIKE", async () => {
  installTestKey();
  const listings = Array.from({ length: 10 }, (_, i) =>
    weatherListing(`w${i}`, "https://shop.example", `/v1/weather/${i}`),
  );
  const tags = listings.map((l) => ({ endpointId: l.id, useBucket: "weather" }));
  const purchases = listings.map((l) => settledPurchase(l.id));
  const likeSql: string[] = [];
  const db = {
    select() {
      return {
        from(table: unknown) {
          const name = getTableName(table as never);
          return {
            where: async (condition: unknown) => {
              const q = sqlOf(condition);
              if (q.sql.toLowerCase().includes("like")) likeSql.push(q.sql);
              if (name === getTableName(x402Endpoints)) return listings;
              if (name === getTableName(x402EndpointCapabilityTags)) return tags;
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
  assert.equal(likeSql.length, 0);
  assert.equal(body!.protect_pass_rate_30d, null);
});

test("table: R-protect-read-failure does not sign a guessed rate", async () => {
  installTestKey();
  const listings = Array.from({ length: 10 }, (_, i) =>
    weatherListing(`w${i}`, `https://pure-${i}.example`, "/v1/weather"),
  );
  const purchases = listings.map((l) => settledPurchase(l.id));
  const queried: string[] = [];
  const db = mockDb({
    listings,
    tags: listings.map((l) => ({ endpointId: l.id, useBucket: "weather" })),
    purchases,
    protectThrows: true,
    queried,
  });
  const result = await loadSignedPriceReference(db as never, { use_bucket: "weather", network: null });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.body.status, "ok");
    assert.equal(result.body.protect_pass_rate_30d, null);
  }
  assert.equal(queried.includes(getTableName(protectOutcomes)), false);
});
