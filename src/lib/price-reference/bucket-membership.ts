import type { CapabilityTag } from "@/lib/discovery/capability-tags";
import { inferUseBucket } from "@/lib/price-reference/infer-bucket";

export type BucketEndpoint = {
  id: string;
  resourceUrl: string;
  description: string | null;
  network?: string | null;
};

export function networkMatches(endpointNetwork: string | null, filter: string | null): boolean {
  if (!filter) return true;
  if (!endpointNetwork) return false;
  return endpointNetwork === filter;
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
};

export function matchesBucket(
  ep: BucketEndpoint,
  useBucket: CapabilityTag,
  tagsByEndpoint: Map<string, Set<CapabilityTag>>,
  options?: BucketMatchOptions,
): boolean {
  const inferUntagged = options?.inferUntagged !== false;
  const curated = tagsByEndpoint.get(ep.id);
  if (curated && curated.size > 0) return curated.has(useBucket);
  if (!inferUntagged) return false;
  const inferred = inferUseBucket(ep.resourceUrl, ep.description);
  return inferred === useBucket;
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

/** Origins whose every active listing maps only to useBucket (all networks). */
export function originsExclusiveToUseBucket(
  endpoints: readonly BucketEndpoint[],
  useBucket: CapabilityTag,
  tagsByEndpoint: Map<string, Set<CapabilityTag>>,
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
    if (eps.every((ep) => matchesBucket(ep, useBucket, tagsByEndpoint))) exclusive.add(origin);
  }
  return exclusive;
}