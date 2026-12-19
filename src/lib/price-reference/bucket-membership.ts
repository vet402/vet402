import { isCapabilityTag, type CapabilityTag } from "@/lib/discovery/capability-tags";
import { toCaip2 } from "@/lib/observatory/chains";

export type BucketEndpoint = {
  id: string;
  resourceUrl: string;
  description: string | null;
  network?: string | null;
  status?: string | null;
  lastSeenAt?: Date | string | null;
  delistedAt?: Date | string | null;
  firstSeenAt?: Date | string | null;
};

function networkCaipKey(network: string | null): string | null {
  if (!network) return null;
  return (toCaip2(network) ?? network).toLowerCase();
}

export function networkMatches(endpointNetwork: string | null, filter: string | null): boolean {
  if (!filter) return true;
  const endpointKey = networkCaipKey(endpointNetwork);
  const filterKey = networkCaipKey(filter);
  if (!endpointKey || !filterKey) return false;
  return endpointKey === filterKey;
}

export function originOf(resourceUrl: string): string | null {
  try {
    return new URL(resourceUrl).origin;
  } catch {
    return null;
  }
}

export type BucketMatchOptions = {
  /** When false, listings without curated tags never match (tag table read failed). */
  inferUntagged?: boolean;
  /**
   * Endpoint ids whose operator tags were read. When set, a listing missing
   * from this set is undecidable and does not fall through to URL inference.
   */
  tagsReadFor?: ReadonlySet<string>;
};

function timeMs(value: Date | string | null | undefined): number | null {
  if (value == null) return null;
  const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
}

function inWindow(value: Date | string | null | undefined, since: Date, now: Date): boolean {
  const ms = timeMs(value);
  if (ms === null) return false;
  return ms >= since.getTime() && ms <= now.getTime();
}

/** Active listings, or any listing whose timestamps place it in the last 30 days. Unknown timestamps fail closed (kept). */
export function listingExistedInWindow(
  ep: Pick<BucketEndpoint, "status" | "lastSeenAt" | "delistedAt" | "firstSeenAt">,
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

function validCuratedTags(curated: Set<CapabilityTag>): CapabilityTag[] {
  const out: CapabilityTag[] = [];
  for (const tag of curated) {
    if (isCapabilityTag(tag)) out.push(tag);
  }
  return out;
}

/**
 * Signed prices use operator tags only (§4.2 L642: use_bucket is the
 * capability_tags vocabulary). Untagged listings do not enter the signed cohort.
 */
export function listingMatchesUseBucket(
  ep: BucketEndpoint,
  useBucket: CapabilityTag,
  tagsByEndpoint: Map<string, Set<CapabilityTag>>,
  _options?: BucketMatchOptions,
): boolean {
  const curated = tagsByEndpoint.get(ep.id);
  if (!curated || curated.size === 0) return false;
  const valid = validCuratedTags(curated);
  if (valid.length === 0) return false;
  return valid.includes(useBucket);
}

/** Unique inferred or single-tag bucket, or null when attribution is not unique (protect / diagnostics). */
export function uniqueUseBucket(
  ep: BucketEndpoint,
  tagsByEndpoint: Map<string, Set<CapabilityTag>>,
  _options?: BucketMatchOptions,
): CapabilityTag | null {
  const curated = tagsByEndpoint.get(ep.id);
  if (!curated || curated.size === 0) return null;
  const valid = validCuratedTags(curated);
  if (valid.length !== 1) return null;
  return valid[0]!;
}

export function matchesBucket(
  ep: BucketEndpoint,
  useBucket: CapabilityTag,
  tagsByEndpoint: Map<string, Set<CapabilityTag>>,
  options?: BucketMatchOptions,
): boolean {
  return listingMatchesUseBucket(ep, useBucket, tagsByEndpoint, options);
}

/** Endpoints included in price_reference cohort (per-listing bucket; mixed origins allowed). */
export function endpointsForPriceCohort(
  endpoints: readonly BucketEndpoint[],
  useBucket: CapabilityTag,
  tagsByEndpoint: Map<string, Set<CapabilityTag>>,
  networkFilter: string | null,
  options?: BucketMatchOptions,
): BucketEndpoint[] {
  const out: BucketEndpoint[] = [];
  for (const ep of endpoints) {
    if (!networkMatches(ep.network ?? null, networkFilter)) continue;
    if (matchesBucket(ep, useBucket, tagsByEndpoint, options)) out.push(ep);
  }
  return out;
}

/** Origins whose every listing in the provided set maps uniquely to useBucket (all networks). */
export function originsExclusiveToUseBucket(
  endpoints: readonly BucketEndpoint[],
  useBucket: CapabilityTag,
  tagsByEndpoint: Map<string, Set<CapabilityTag>>,
  options?: BucketMatchOptions,
): Set<string> {
  const byOrigin = new Map<string, BucketEndpoint[]>();
  for (const ep of endpoints) {
    const origin = originOf(ep.resourceUrl);
    if (!origin) continue;
    const list = byOrigin.get(origin) ?? [];
    list.push(ep);
    byOrigin.set(origin, list);
  }
  const exclusive = new Set<string>();
  for (const [origin, eps] of byOrigin) {
    if (eps.length === 0) continue;
    if (eps.every((ep) => listingMatchesUseBucket(ep, useBucket, tagsByEndpoint, options))) {
      exclusive.add(origin);
    }
  }
  return exclusive;
}
