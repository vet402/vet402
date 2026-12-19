/**
 * Spec v2.2 §4.2 (spec_v2.2.md L640–716) naive reference: row arrays → signed payload fields.
 * No imports from @/lib/price-reference/* (written against the spec block only).
 */
import type { AffiliatedListsState } from "@/lib/protect/affiliated-lists";
import {
  summarizeProtectEligible,
  type PayerResolution,
  type ProtectOutcomeRow,
} from "@/lib/protect/evidence";

/** L672–679 §4.2 input.use_bucket enum */
export const SPEC42_USE_BUCKETS = [
  "web-search",
  "market-data",
  "crypto-price",
  "news-feed",
  "weather",
  "llm-inference",
  "embedding",
  "image-gen",
  "audio-tts",
  "code-exec",
  "doc-parse",
  "translation",
  "kyc-verify",
  "onchain-analytics",
  "social-data",
  "storage",
] as const;

export type Spec42UseBucket = (typeof SPEC42_USE_BUCKETS)[number];

const BUCKET_SET = new Set<string>(SPEC42_USE_BUCKETS);

export type Spec42ListingRow = {
  id: string;
  resourceUrl: string;
  description: string | null;
  network: string | null;
  status: string;
  lastSeenAt: Date | null;
  delistedAt: Date | null;
  firstSeenAt: Date | null;
};

export type Spec42TagRow = { endpointId: string; useBucket: string };

export type Spec42PurchaseRow = {
  endpointId: string;
  status: string;
  httpStatusPaid: number | null;
  payloadNonEmpty: boolean | null;
  amountUnits: string;
  network: string;
  asset: string;
  attemptedAt: Date;
};

export type Spec42ProtectRow = ProtectOutcomeRow;
export type Spec42PayerResolution = PayerResolution;

export type Spec42Input = { use_bucket: Spec42UseBucket; network: string | null };

export type Spec42UnsignedBody = {
  type: "price_reference.v1";
  input: Spec42Input;
  status: "ok" | "insufficient_sample";
  listings_n: number;
  distinct_settled_30d: number;
  price_usd: { p25: string; median: string; p75: string } | null;
  delivered_rate_30d: number | null;
  effective_price_median_usd: string | null;
  delivered_per_dollar: number | null;
  protect_pass_rate_30d: number | null;
};

const WINDOW_MS = 30 * 86_400_000;

function round6(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}

function originOf(resourceUrl: string): string | null {
  try {
    return new URL(resourceUrl).origin;
  } catch {
    return null;
  }
}

function networkMatches(endpointNetwork: string | null, filter: string | null): boolean {
  if (!filter) return true;
  if (!endpointNetwork) return false;
  return endpointNetwork === filter;
}

function timeMs(value: Date | null): number | null {
  if (value == null) return null;
  const ms = value.getTime();
  return Number.isFinite(ms) ? ms : null;
}

function inWindow(value: Date | null, since: Date, now: Date): boolean {
  const ms = timeMs(value);
  if (ms === null) return false;
  return ms >= since.getTime() && ms <= now.getTime();
}

/** Listing visibility for cohort window (fail-closed: unknown timestamps kept). */
function listingExistedInWindow(
  ep: Pick<Spec42ListingRow, "status" | "lastSeenAt" | "delistedAt" | "firstSeenAt">,
  since: Date,
  now: Date,
): boolean {
  if (!ep.status || ep.status === "active") return true;
  if (inWindow(ep.lastSeenAt, since, now) || inWindow(ep.delistedAt, since, now) || inWindow(ep.firstSeenAt, since, now)) {
    return true;
  }
  if (ep.lastSeenAt == null && ep.delistedAt == null) return true;
  return false;
}

/**
 * §4.2 names the 16-tag vocabulary and does not define URL inference.
 * Signed prices fail closed: an untagged listing counts only when tokens
 * uniquely name one bucket. Ambiguous tokens (token, chat, feed, price) do not count.
 */
type InferRule = { tag: Spec42UseBucket; any: readonly string[]; all?: readonly string[] };
const INFER_RULES: readonly InferRule[] = [
  { tag: "weather", any: ["weather"] },
  { tag: "translation", any: ["translate", "translation"] },
  { tag: "image-gen", any: ["draw", "generate", "png", "webp"], all: ["image"] },
  { tag: "llm-inference", any: ["llm", "inference", "completion"] },
  { tag: "embedding", any: ["embed", "embedding"] },
  { tag: "crypto-price", any: ["crypto"], all: ["price"] },
  { tag: "crypto-price", any: ["token"], all: ["price"] },
  { tag: "market-data", any: ["stock", "forex", "equity"] },
  { tag: "news-feed", any: ["news", "rss", "headline"] },
  { tag: "audio-tts", any: ["tts"] },
  { tag: "code-exec", any: ["sandbox", "runtime"] },
  { tag: "code-exec", any: ["code"], all: ["exec"] },
  { tag: "doc-parse", any: ["pdf", "ocr"] },
  { tag: "doc-parse", any: ["parse"], all: ["document"] },
  { tag: "kyc-verify", any: ["kyc"] },
  { tag: "onchain-analytics", any: ["onchain", "blockchain", "defi"] },
  { tag: "social-data", any: ["twitter", "instagram", "tiktok", "reddit", "linkedin"] },
  { tag: "storage", any: ["ipfs"] },
  { tag: "web-search", any: ["serp"] },
  { tag: "web-search", any: ["search", "query"], all: ["search", "query"] },
];

function inferBucket(resourceUrl: string, description: string | null): Spec42UseBucket | null {
  const tokens = new Set<string>();
  const add = (w: string) => {
    const t = w.toLowerCase();
    if (t.length >= 3) tokens.add(t);
  };
  try {
    const u = new URL(resourceUrl);
    for (const part of u.pathname.split(/[^a-z0-9]+/)) add(part);
    for (const part of u.hostname.split(/[^a-z0-9]+/)) add(part);
  } catch {
    return null;
  }
  if (description) {
    for (const part of description.toLowerCase().split(/[^a-z0-9]+/)) add(part);
  }
  const hits = new Set<Spec42UseBucket>();
  for (const rule of INFER_RULES) {
    if (!rule.any.some((w) => tokens.has(w))) continue;
    if (rule.all && !rule.all.every((w) => tokens.has(w))) continue;
    hits.add(rule.tag);
  }
  if (hits.size !== 1) return null;
  return [...hits][0]!;
}

function tagsByEndpointFromRows(tagRows: readonly Spec42TagRow[]): Map<string, Set<Spec42UseBucket>> {
  const map = new Map<string, Set<Spec42UseBucket>>();
  for (const row of tagRows) {
    if (!BUCKET_SET.has(row.useBucket)) continue;
    const set = map.get(row.endpointId) ?? new Set<Spec42UseBucket>();
    set.add(row.useBucket as Spec42UseBucket);
    map.set(row.endpointId, set);
  }
  return map;
}

/**
 * L642: requested use_bucket among curated capability_tags (multi-tag allowed).
 * Out-of-vocabulary rows are ignored. A listing whose curated rows are all
 * outside the 16-tag vocabulary stays out and does not fall through to inference.
 */
function listingInBucket(
  ep: Spec42ListingRow,
  useBucket: Spec42UseBucket,
  tags: Map<string, Set<Spec42UseBucket>>,
  inferUntagged: boolean,
  taggedIds: ReadonlySet<string>,
  tagsReadFor?: ReadonlySet<string>,
): boolean {
  if (taggedIds.has(ep.id)) {
    const curated = tags.get(ep.id);
    return Boolean(curated && curated.has(useBucket));
  }
  if (tagsReadFor && !tagsReadFor.has(ep.id)) return false;
  if (!inferUntagged) return false;
  return inferBucket(ep.resourceUrl, ep.description) === useBucket;
}

function originsExclusive(
  endpoints: readonly Spec42ListingRow[],
  useBucket: Spec42UseBucket,
  tags: Map<string, Set<Spec42UseBucket>>,
  inferUntagged: boolean,
  taggedIds: ReadonlySet<string>,
  tagsReadFor?: ReadonlySet<string>,
): Set<string> {
  const byOrigin = new Map<string, Spec42ListingRow[]>();
  for (const ep of endpoints) {
    const origin = originOf(ep.resourceUrl);
    if (!origin) continue;
    const list = byOrigin.get(origin) ?? [];
    list.push(ep);
    byOrigin.set(origin, list);
  }
  const out = new Set<string>();
  for (const [origin, eps] of byOrigin) {
    if (eps.every((ep) => listingInBucket(ep, useBucket, tags, inferUntagged, taggedIds, tagsReadFor))) {
      out.add(origin);
    }
  }
  return out;
}

const BASE_USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";

/** L643 USDC ledger units → micro (TOOLS:151 / same asset gate as production USDC on Base). */
function ledgerUsdcToMicro(units: string, network: string, asset: string): bigint | null {
  if (!network || !asset) return null;
  const assetLower = asset.toLowerCase();
  const isUsdc =
    assetLower === "usdc" ||
    assetLower === BASE_USDC ||
    assetLower === "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913".toLowerCase();
  if (!isUsdc || network !== "eip155:8453") return null;
  if (!/^\d{1,30}$/.test(units)) return null;
  try {
    return BigInt(units);
  } catch {
    return null;
  }
}

function microToUsd6(micro: bigint): string {
  const whole = micro / 1_000_000n;
  const frac = micro % 1_000_000n;
  return `${whole.toString()}.${frac.toString().padStart(6, "0")}`;
}

function sortMicros(values: readonly bigint[]): bigint[] {
  return [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function lerp(a: bigint, b: bigint, num: bigint, den: bigint): bigint {
  const prod = (b - a) * num;
  const half = den / 2n;
  if (prod >= 0n) return a + (prod + half) / den;
  return a - ((-prod + half) / den);
}

function pick(sorted: readonly bigint[], numer: bigint, denom: bigint): bigint {
  if (sorted.length === 0) return 0n;
  if (sorted.length === 1) return sorted[0]!;
  const idxNum = numer * BigInt(sorted.length - 1);
  const lo = Number(idxNum / denom);
  if (idxNum % denom === 0n) return sorted[lo]!;
  const hi = lo + 1;
  return lerp(sorted[lo]!, sorted[hi]!, idxNum % denom, denom);
}

function medianMicro(vals: readonly bigint[]): bigint | null {
  if (vals.length === 0) return null;
  return pick(sortMicros(vals), 1n, 2n);
}

function percentileStrings(micros: readonly bigint[]): { p25: string; median: string; p75: string } | null {
  if (micros.length === 0) return null;
  const sorted = sortMicros(micros);
  return {
    p25: microToUsd6(pick(sorted, 1n, 4n)),
    median: microToUsd6(pick(sorted, 1n, 2n)),
    p75: microToUsd6(pick(sorted, 3n, 4n)),
  };
}

/** §4.2 delivery-adjusted price: unknown payload is not a successful delivery. */
function isDelivered(status: string, httpStatusPaid: number | null, payloadNonEmpty: boolean | null): boolean {
  if (status !== "settled") return false;
  const code = httpStatusPaid;
  if (typeof code !== "number" || code < 200 || code > 299 || code === 202) return false;
  return payloadNonEmpty === true;
}

export type Spec42ComputeParams = {
  input: Spec42Input;
  now: Date;
  listings: readonly Spec42ListingRow[];
  /** All listings on cohort origins (exclusivity; includes delisted before window). */
  exclusivityListings: readonly Spec42ListingRow[];
  tagRows: readonly Spec42TagRow[];
  inferUntagged: boolean;
  /**
   * Endpoint ids whose operator tags were read. When set, a listing missing
   * from this set is undecidable: §4.2 assigns use_bucket from capability_tags,
   * so an unread listing does not fall through to URL tokens.
   */
  tagsReadFor?: ReadonlySet<string>;
  purchases: readonly Spec42PurchaseRow[];
  protectRows: readonly Spec42ProtectRow[];
  payerByUnitKey: ReadonlyMap<string, Spec42PayerResolution>;
  affiliatedLists: AffiliatedListsState;
};

/** Aggregate unsigned body per §4.2 floors (L644) and schema fields (L652–701). */
export function spec42ComputeUnsigned(params: Spec42ComputeParams): Spec42UnsignedBody {
  const { input, now } = params;
  const since = new Date(now.getTime() - WINDOW_MS);
  const tags = tagsByEndpointFromRows(params.tagRows);
  const taggedIds = new Set(params.tagRows.map((row) => row.endpointId));

  const windowListings = params.listings.filter((e) => listingExistedInWindow(e, since, now));
  const active = windowListings.filter((e) => e.status === "active" || !e.status);
  const inBucket = active.filter(
    (ep) =>
      listingInBucket(ep, input.use_bucket, tags, params.inferUntagged, taggedIds, params.tagsReadFor) &&
      networkMatches(ep.network, input.network),
  );
  const listings_n = inBucket.length;
  const bucketIds = new Set(inBucket.map((e) => e.id));

  const nowMs = now.getTime();
  const sinceMs = since.getTime();
  const purchaseInWindow = params.purchases.filter((p) => {
    if (!bucketIds.has(p.endpointId)) return false;
    if (!networkMatches(p.network, input.network)) return false;
    const t = p.attemptedAt.getTime();
    return t >= sinceMs && t <= nowMs;
  });

  const settled = purchaseInWindow.filter((p) => p.status === "settled");
  const distinct_settled_30d = new Set(settled.map((p) => p.endpointId)).size;

  const amountsByListing = new Map<string, bigint[]>();
  for (const p of settled) {
    const micro = ledgerUsdcToMicro(p.amountUnits, p.network, p.asset);
    if (micro === null || micro <= 0n) continue;
    const list = amountsByListing.get(p.endpointId) ?? [];
    list.push(micro);
    amountsByListing.set(p.endpointId, list);
  }
  const listingMedians: bigint[] = [];
  for (const amounts of amountsByListing.values()) {
    const m = medianMicro(amounts);
    if (m !== null && m > 0n) listingMedians.push(m);
  }
  const distinct_settled_usd_30d = amountsByListing.size;

  const settledRowsLen = settled.length;
  const usdSampleOk = distinct_settled_usd_30d >= 10 && listingMedians.length > 0;
  /** L644 k-anonymity: listings_n >= 3 && distinct_settled_30d >= 10 */
  const sufficient =
    listings_n >= 3 && distinct_settled_30d >= 10 && (settledRowsLen === 0 || usdSampleOk);
  const status: "ok" | "insufficient_sample" = sufficient ? "ok" : "insufficient_sample";

  let delivered_rate_30d: number | null = null;
  let price_usd: Spec42UnsignedBody["price_usd"] = null;
  let effective_price_median_usd: string | null = null;
  let delivered_per_dollar: number | null = null;

  if (status === "ok" && usdSampleOk && settledRowsLen > 0) {
    const usdSettled = settled.filter((p) => {
      const micro = ledgerUsdcToMicro(p.amountUnits, p.network, p.asset);
      return micro !== null && micro > 0n;
    });
    const delivered = usdSettled.filter((p) => isDelivered(p.status, p.httpStatusPaid, p.payloadNonEmpty)).length;
    if (usdSettled.length > 0) {
      delivered_rate_30d = round6(delivered / usdSettled.length);
      price_usd = percentileStrings(listingMedians);
      const med = medianMicro(listingMedians);
      if (med !== null && delivered_rate_30d > 0 && price_usd) {
        const rateMicro = BigInt(Math.round(delivered_rate_30d * 1_000_000));
        if (rateMicro > 0n) {
          effective_price_median_usd = microToUsd6((med * 1_000_000n + rateMicro - 1n) / rateMicro);
        }
        const medianUsd = Number(microToUsd6(med));
        if (medianUsd > 0) delivered_per_dollar = round6(delivered_rate_30d / medianUsd);
      }
    }
  }

  const exclusive = originsExclusive(
    params.exclusivityListings,
    input.use_bucket,
    tags,
    params.inferUntagged,
    taggedIds,
    params.tagsReadFor,
  );
  const protectOrigins = new Set<string>();
  for (const ep of inBucket) {
    const o = originOf(ep.resourceUrl);
    if (o && exclusive.has(o)) protectOrigins.add(o);
  }

  let protect_pass_rate_30d: number | null = null;
  if (status === "ok" && protectOrigins.size > 0) {
    const scoped = params.protectRows.filter((row) => {
      if (!protectOrigins.has(row.origin)) return false;
      if (!networkMatches(row.chain, input.network)) return false;
      const decided = Date.parse(row.decidedAt);
      if (!Number.isFinite(decided) || decided > nowMs) return false;
      return nowMs - decided <= WINDOW_MS;
    });
    const summary = summarizeProtectEligible({
      rows: scoped,
      payerByUnitKey: params.payerByUnitKey,
      observedAt: now,
      affiliatedLists: params.affiliatedLists,
    });
    if (summary?.status === "qualified") {
      const n = summary.pass_30d + summary.fail_30d;
      if (n >= 3) protect_pass_rate_30d = round6(summary.pass_30d / n);
    }
  }

  if (status !== "ok") {
    price_usd = null;
    delivered_rate_30d = null;
    effective_price_median_usd = null;
    delivered_per_dollar = null;
    protect_pass_rate_30d = null;
  }

  return {
    type: "price_reference.v1",
    input,
    status,
    listings_n,
    distinct_settled_30d,
    price_usd,
    delivered_rate_30d,
    effective_price_median_usd,
    delivered_per_dollar,
    protect_pass_rate_30d,
  };
}

export function spec42BodiesEqual(a: Spec42UnsignedBody, b: Spec42UnsignedBody): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}