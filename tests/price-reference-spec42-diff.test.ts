import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomInt } from "node:crypto";
import type { CapabilityTag } from "@/lib/discovery/capability-tags";
import { priceReferenceUnsignedFromSnapshot } from "@/lib/price-reference/snapshot";
import { verifiedEmptyAffiliatedListsState } from "@/lib/protect/affiliated-lists";
import { normalizedUnitKey } from "@/lib/protect/outcome-report";
import type { ProtectOutcomeRow } from "@/lib/protect/evidence";
import { loadSignedPriceReference } from "@/lib/price-reference/handle";
import { resetResponseSigningCacheForTests } from "@/lib/signing/response-signature";
import {
  spec42ComputeUnsigned,
  spec42BodiesEqual,
  type Spec42Input,
  type Spec42ListingRow,
  type Spec42PurchaseRow,
  type Spec42TagRow,
  SPEC42_USE_BUCKETS,
} from "./price-reference-spec42-reference";

const NOW = new Date("2026-12-19T00:00:00.000Z");
const NETWORK = "eip155:8453";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

type Scenario = {
  id: string;
  input: Spec42Input;
  listings: Spec42ListingRow[];
  exclusivityListings: Spec42ListingRow[];
  tagRows: Spec42TagRow[];
  inferUntagged: boolean;
  tagsReadFor?: ReadonlySet<string>;
  purchases: Spec42PurchaseRow[];
  protectRows?: ProtectOutcomeRow[];
  payerByUnitKey?: Map<string, { payerKey: string | null; unresolved: boolean; amountAtomic: bigint }>;
};

function originOf(url: string): string {
  return new URL(url).origin;
}

function buildExclusivity(listings: readonly Spec42ListingRow[], cohort: readonly Spec42ListingRow[]): Spec42ListingRow[] {
  const origins = new Set(cohort.map((e) => originOf(e.resourceUrl)));
  const byId = new Map<string, Spec42ListingRow>();
  for (const row of listings) {
    if (origins.has(originOf(row.resourceUrl))) byId.set(row.id, row);
  }
  return [...byId.values()];
}

function toSnapshot(s: Scenario) {
  const tagsByEndpoint = new Map<string, Set<CapabilityTag>>();
  for (const row of s.tagRows) {
    const set = tagsByEndpoint.get(row.endpointId) ?? new Set<CapabilityTag>();
    set.add(row.useBucket as CapabilityTag);
    tagsByEndpoint.set(row.endpointId, set);
  }
  return {
    input: s.input,
    now: NOW,
    endpoints: s.listings,
    exclusivityEndpoints: s.exclusivityListings,
    tagsByEndpoint,
    inferUntagged: s.inferUntagged,
    tagsReadFor: s.tagsReadFor,
    purchaseRows: s.purchases,
    protectRows: s.protectRows ?? [],
    affiliatedLists: verifiedEmptyAffiliatedListsState(),
    payerByUnitKey: s.payerByUnitKey ?? new Map(),
  };
}

function compareScenario(s: Scenario) {
  const ref = spec42ComputeUnsigned({
    input: s.input,
    now: NOW,
    listings: s.listings,
    exclusivityListings: s.exclusivityListings,
    tagRows: s.tagRows,
    inferUntagged: s.inferUntagged,
    tagsReadFor: s.tagsReadFor,
    purchases: s.purchases,
    protectRows: s.protectRows ?? [],
    payerByUnitKey: s.payerByUnitKey ?? new Map(),
    affiliatedLists: verifiedEmptyAffiliatedListsState(),
  });
  const impl = priceReferenceUnsignedFromSnapshot(toSnapshot(s));
  const strip = (b: typeof ref) => ({
    type: b.type,
    input: b.input,
    status: b.status,
    listings_n: b.listings_n,
    distinct_settled_30d: b.distinct_settled_30d,
    price_usd: b.price_usd,
    delivered_rate_30d: b.delivered_rate_30d,
    effective_price_median_usd: b.effective_price_median_usd,
    delivered_per_dollar: b.delivered_per_dollar,
    protect_pass_rate_30d: b.protect_pass_rate_30d,
  });
  assert.equal(spec42BodiesEqual(strip(ref), strip(impl)), true, s.id);
}

function weatherListing(id: string, origin: string, path: string, status = "active"): Spec42ListingRow {
  return {
    id,
    resourceUrl: `${origin}${path}`,
    description: "weather",
    network: NETWORK,
    status,
    lastSeenAt: status === "active" ? NOW : new Date("2026-12-10T00:00:00.000Z"),
    delistedAt: status === "active" ? null : new Date("2026-12-10T00:00:00.000Z"),
    firstSeenAt: new Date("2026-11-01T00:00:00.000Z"),
  };
}

function qualifiedProtect(origin: string): {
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

const UNIQUE_PATH_FOR_BUCKET: Record<(typeof SPEC42_USE_BUCKETS)[number], string> = {
  "web-search": "serp",
  "market-data": "stock",
  "crypto-price": "crypto/price",
  "news-feed": "news",
  weather: "weather",
  "llm-inference": "llm",
  embedding: "embed",
  "image-gen": "image/draw",
  "audio-tts": "tts",
  "code-exec": "sandbox",
  "doc-parse": "pdf",
  translation: "translate",
  "kyc-verify": "kyc",
  "onchain-analytics": "onchain",
  "social-data": "twitter",
  storage: "ipfs",
};

function purchase(
  endpointId: string,
  amountUnits: string,
  attemptedAt: Date,
  payloadNonEmpty: boolean | null = true,
): Spec42PurchaseRow {
  return {
    endpointId,
    status: "settled",
    httpStatusPaid: 200,
    payloadNonEmpty,
    amountUnits,
    network: NETWORK,
    asset: USDC,
    attemptedAt,
  };
}

const AUDIT_CASES: Scenario[] = [
  {
    id: "AUDIT_HIGH1_dual_tag_weather_median",
    input: { use_bucket: "weather", network: null },
    listings: [
      ...Array.from({ length: 10 }, (_, i) => weatherListing(`w${i}`, "https://pure-a.example", `/v1/w/${i}`)),
      ...Array.from({ length: 10 }, (_, i) => weatherListing(`d${i}`, "https://pure-b.example", `/v1/d/${i}`)),
    ],
    exclusivityListings: [],
    tagRows: [
      ...Array.from({ length: 10 }, (_, i) => ({ endpointId: `d${i}`, useBucket: "weather" })),
      ...Array.from({ length: 10 }, (_, i) => ({ endpointId: `d${i}`, useBucket: "news-feed" })),
    ],
    inferUntagged: true,
    purchases: [
      ...Array.from({ length: 10 }, (_, i) => purchase(`w${i}`, "1000000", NOW)),
      ...Array.from({ length: 10 }, (_, i) => purchase(`d${i}`, "3000000", NOW)),
    ],
    protectRows: [],
    payerByUnitKey: new Map(),
  },
  {
    id: "AUDIT_HIGH2_future_purchase_excluded",
    input: { use_bucket: "weather", network: null },
    listings: Array.from({ length: 10 }, (_, i) => weatherListing(`w${i}`, "https://pure-f.example", `/v1/w/${i}`)),
    exclusivityListings: [],
    tagRows: [],
    inferUntagged: true,
    purchases: [
      ...Array.from({ length: 9 }, (_, i) => purchase(`w${i}`, "1000000", NOW)),
      purchase("w9", "100000000", new Date("2027-01-01T00:00:00.000Z")),
    ],
  },
  {
    id: "AUDIT_MED_protect_delisted_other_use_off_origin",
    input: { use_bucket: "weather", network: NETWORK },
    listings: [
      ...Array.from({ length: 10 }, (_, i) => weatherListing(`w${i}`, "https://shop-audit.example", `/v1/weather/${i}`)),
      {
        ...weatherListing("t1", "https://shop-audit.example", "/v1/translate", "delisted"),
        description: "translation API",
        delistedAt: new Date("2026-10-01T00:00:00.000Z"),
        lastSeenAt: new Date("2026-10-01T00:00:00.000Z"),
      },
    ],
    exclusivityListings: [],
    tagRows: [],
    inferUntagged: true,
    purchases: Array.from({ length: 10 }, (_, i) => purchase(`w${i}`, "1000000", NOW)),
  },
  {
    id: "AUDIT_MED1_out_of_vocab_tag_keeps_valid_weather",
    input: { use_bucket: "weather", network: null },
    listings: [
      ...Array.from({ length: 10 }, (_, i) => weatherListing(`a${i}`, "https://pure-a.example", `/v1/w/${i}`)),
      ...Array.from({ length: 10 }, (_, i) => weatherListing(`b${i}`, "https://pure-b.example", `/v1/w/${i}`)),
    ],
    exclusivityListings: [],
    tagRows: [
      ...Array.from({ length: 10 }, (_, i) => ({ endpointId: `a${i}`, useBucket: "weather" })),
      ...Array.from({ length: 10 }, (_, i) => ({ endpointId: `b${i}`, useBucket: "weather" })),
      ...Array.from({ length: 10 }, (_, i) => ({ endpointId: `b${i}`, useBucket: "weathr" })),
    ],
    inferUntagged: true,
    purchases: [
      ...Array.from({ length: 10 }, (_, i) => purchase(`a${i}`, "1000000", NOW)),
      ...Array.from({ length: 10 }, (_, i) => purchase(`b${i}`, "10000000", NOW)),
    ],
  },
  {
    id: "AUDIT_MED2_oauth_token_not_crypto_price",
    input: { use_bucket: "crypto-price", network: null },
    listings: Array.from({ length: 10 }, (_, i) => ({
      id: `t${i}`,
      resourceUrl: `https://vendor-${i}.example/oauth/token`,
      description: null,
      network: NETWORK,
      status: "active",
      lastSeenAt: NOW,
      delistedAt: null,
      firstSeenAt: new Date("2026-11-01T00:00:00.000Z"),
    })),
    exclusivityListings: [],
    tagRows: [],
    inferUntagged: true,
    purchases: Array.from({ length: 10 }, (_, i) => purchase(`t${i}`, "5000000", NOW)),
  },
  {
    id: "AUDIT_MED3_payload_null_not_delivered",
    input: { use_bucket: "weather", network: null },
    listings: Array.from({ length: 10 }, (_, i) => weatherListing(`w${i}`, "https://pure-n.example", `/v1/w/${i}`)),
    exclusivityListings: [],
    tagRows: Array.from({ length: 10 }, (_, i) => ({ endpointId: `w${i}`, useBucket: "weather" })),
    inferUntagged: true,
    purchases: Array.from({ length: 10 }, (_, i) => purchase(`w${i}`, "1000000", NOW, null)),
  },
  {
    id: "AUDIT_HIGH_legacy_translation_tag_out_of_window",
    input: { use_bucket: "weather", network: null },
    listings: Array.from({ length: 10 }, (_, i) => weatherListing(`w${i}`, "https://shop.example", `/w/${i}`)),
    exclusivityListings: [],
    tagRows: [
      ...Array.from({ length: 10 }, (_, i) => ({ endpointId: `w${i}`, useBucket: "weather" })),
      { endpointId: "legacy", useBucket: "translation" },
    ],
    inferUntagged: true,
    purchases: Array.from({ length: 10 }, (_, i) => purchase(`w${i}`, "1000000", NOW)),
    ...qualifiedProtect("https://shop.example"),
  },
];

for (const base of AUDIT_CASES) {
  base.exclusivityListings = buildExclusivity(base.listings, base.listings);
  if (base.id === "AUDIT_HIGH_legacy_translation_tag_out_of_window") {
    base.exclusivityListings = [
      ...base.listings,
      {
        id: "legacy",
        resourceUrl: "https://shop.example/v1/weather/legacy",
        description: null,
        network: NETWORK,
        status: "delisted",
        lastSeenAt: new Date("2024-01-01T00:00:00.000Z"),
        delistedAt: new Date("2024-01-01T00:00:00.000Z"),
        firstSeenAt: new Date("2024-01-01T00:00:00.000Z"),
      },
    ];
  }
}

test("spec42 diff: audit review cases match implementation", () => {
  for (const scenario of AUDIT_CASES) {
    compareScenario(scenario);
    if (scenario.id === "AUDIT_HIGH1_dual_tag_weather_median") {
      const body = priceReferenceUnsignedFromSnapshot(toSnapshot(scenario));
      assert.equal(body.status, "ok");
      assert.equal(body.listings_n, 20);
      assert.equal(body.price_usd?.median, "2.000000");
    }
    if (scenario.id === "AUDIT_HIGH2_future_purchase_excluded") {
      const body = priceReferenceUnsignedFromSnapshot(toSnapshot(scenario));
      assert.equal(body.status, "insufficient_sample");
      assert.equal(body.price_usd, null);
      assert.equal(body.distinct_settled_30d, 9);
    }
    if (scenario.id === "AUDIT_MED_protect_delisted_other_use_off_origin") {
      const body = priceReferenceUnsignedFromSnapshot(toSnapshot(scenario));
      assert.equal(body.protect_pass_rate_30d, null);
    }
    if (scenario.id === "AUDIT_MED1_out_of_vocab_tag_keeps_valid_weather") {
      const body = priceReferenceUnsignedFromSnapshot(toSnapshot(scenario));
      assert.equal(body.status, "ok");
      assert.equal(body.listings_n, 20);
      assert.equal(body.price_usd?.median, "5.500000");
    }
    if (scenario.id === "AUDIT_MED2_oauth_token_not_crypto_price") {
      const body = priceReferenceUnsignedFromSnapshot(toSnapshot(scenario));
      assert.equal(body.status, "insufficient_sample");
      assert.equal(body.listings_n, 0);
      assert.equal(body.price_usd, null);
    }
    if (scenario.id === "AUDIT_MED3_payload_null_not_delivered") {
      const body = priceReferenceUnsignedFromSnapshot(toSnapshot(scenario));
      assert.equal(body.status, "ok");
      assert.equal(body.listings_n, 10);
      assert.equal(body.price_usd?.median, "1.000000");
      assert.equal(body.delivered_rate_30d, 0);
      assert.equal(body.effective_price_median_usd, null);
    }
    if (scenario.id === "AUDIT_HIGH_legacy_translation_tag_out_of_window") {
      const body = priceReferenceUnsignedFromSnapshot(toSnapshot(scenario));
      assert.equal(body.status, "ok");
      assert.equal(body.protect_pass_rate_30d, null);
    }
  }
});

test("spec42 diff: pseudo-random scenarios (400 cases)", () => {
  for (let seed = 0; seed < 400; seed += 1) {
    const bucket = SPEC42_USE_BUCKETS[seed % SPEC42_USE_BUCKETS.length]!;
    const listingCount = seed % 5 === 0 ? 10 : 3 + (seed % 8);
    const listings: Spec42ListingRow[] = [];
    const tagRows: Spec42TagRow[] = [];
    const purchases: Spec42PurchaseRow[] = [];
    for (let i = 0; i < listingCount; i += 1) {
      const id = `L${seed}-${i}`;
      const origin = `https://vendor-${seed % 17}.example`;
      listings.push({
        id,
        resourceUrl: `${origin}/v1/${bucket}/${i}`,
        description: bucket,
        network: seed % 5 === 0 ? NETWORK : seed % 6 === 0 ? null : NETWORK,
        status: seed % 5 !== 0 && seed % 11 === 0 ? "delisted" : "active",
        lastSeenAt: NOW,
        delistedAt: seed % 5 !== 0 && seed % 11 === 0 ? new Date("2026-12-15T00:00:00.000Z") : null,
        firstSeenAt: new Date("2026-11-01T00:00:00.000Z"),
      });
      tagRows.push({ endpointId: id, useBucket: bucket });
      if (seed % 13 === 0) tagRows.push({ endpointId: id, useBucket: "news-feed" });
      if (seed % 7 === 0) tagRows.push({ endpointId: id, useBucket: "weathr" });
      if (seed % 5 === 0 || seed % 3 !== 0) {
        const amount = String(500_000 + randomInt(2_000_000));
        const daysAgo = randomInt(29);
        const payload: boolean | null = seed % 6 === 0 ? null : true;
        purchases.push(
          purchase(id, amount, new Date(NOW.getTime() - daysAgo * 86_400_000), payload),
        );
        if (seed % 17 === 0) {
          purchases.push(purchase(id, String(randomInt(9_000_000)), new Date("2027-06-01T00:00:00.000Z")));
        }
      }
    }
    if (seed % 8 === 0) {
      for (let i = 0; i < 4; i += 1) {
        const id = `T${seed}-${i}`;
        listings.push({
          id,
          resourceUrl: `https://oauth-${seed}.example/oauth/token`,
          description: seed % 16 === 0 ? "chat feed" : null,
          network: NETWORK,
          status: "active",
          lastSeenAt: NOW,
          delistedAt: null,
          firstSeenAt: new Date("2026-11-01T00:00:00.000Z"),
        });
        purchases.push(purchase(id, "5000000", NOW, seed % 5 === 0 ? null : true));
      }
    }
    const exclusivity = buildExclusivity(listings, listings);
    let tagsReadFor: Set<string> | undefined;
    if (seed % 5 === 0) {
      const origin = `https://vendor-${seed % 17}.example`;
      const other = SPEC42_USE_BUCKETS[(seed + 3) % SPEC42_USE_BUCKETS.length]!;
      const extraId = `X${seed}`;
      exclusivity.push({
        id: extraId,
        resourceUrl: `${origin}/v1/${UNIQUE_PATH_FOR_BUCKET[bucket]}/legacy`,
        description: null,
        network: NETWORK,
        status: "delisted",
        lastSeenAt: new Date("2024-01-01T00:00:00.000Z"),
        delistedAt: new Date("2024-01-01T00:00:00.000Z"),
        firstSeenAt: new Date("2024-01-01T00:00:00.000Z"),
      });
      if (seed % 10 === 0) {
        tagsReadFor = new Set(listings.map((row) => row.id));
      } else {
        tagRows.push({ endpointId: extraId, useBucket: other === bucket ? "translation" : other });
      }
    }
    const originForProtect = `https://vendor-${seed % 17}.example`;
    const protect = seed % 5 === 0 ? qualifiedProtect(originForProtect) : { protectRows: [], payerByUnitKey: new Map() };
    compareScenario({
      id: `random-${seed}`,
      input: { use_bucket: bucket, network: seed % 4 === 0 ? NETWORK : null },
      listings,
      exclusivityListings: exclusivity,
      tagRows,
      inferUntagged: seed % 19 !== 0,
      tagsReadFor,
      purchases,
      protectRows: protect.protectRows,
      payerByUnitKey: protect.payerByUnitKey,
    });
  }
});

test("AUDIT_MED_TAG_READ: tag failure does not return signed 200", async () => {
  const { privateKey } = generateKeyPairSync("ed25519");
  process.env.VET402_RESPONSE_SIGNING_KEY = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  resetResponseSigningCacheForTests();
  let pass = 0;
  const db = {
    select() {
      return {
        from() {
          return {
            where: async () => {
              pass += 1;
              if (pass === 1) {
                return [
                  {
                    id: "ep1",
                    resourceUrl: "https://vendor.example/v1/weather",
                    description: null,
                    network: NETWORK,
                    status: "active",
                    lastSeenAt: NOW,
                    delistedAt: null,
                    firstSeenAt: NOW,
                  },
                ];
              }
              throw Object.assign(new Error("permission denied"), { code: "42501" });
            },
          };
        },
      };
    },
  };
  const result = await loadSignedPriceReference(db as never, { use_bucket: "weather", network: null });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, "temporarily_unavailable");
});