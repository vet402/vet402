import { DELIVERY_FEED_CACHE_MS } from "@/lib/delivery/sellers-feed-cache";
import type { DeliveryFeedSnapshot } from "@/lib/delivery/sellers-feed";
import type { DiscoveryResource } from "./x402-types";

export type DiscoveryResourcesIndex = {
  as_of: string;
  items: readonly DiscoveryResource[];
};

let cached: { at: number; index: DiscoveryResourcesIndex } | null = null;

export function resetDiscoveryResourcesCacheForTest(): void {
  cached = null;
}

export function seedDiscoveryResourcesCacheForTest(index: DiscoveryResourcesIndex, cachedAgeMs: number): void {
  cached = { at: Date.now() - cachedAgeMs, index };
}

export function getDiscoveryResourcesIndexCached(
  snapshot: DeliveryFeedSnapshot,
  build: (snapshot: DeliveryFeedSnapshot) => Promise<DiscoveryResourcesIndex>,
): Promise<DiscoveryResourcesIndex> {
  const now = Date.now();
  if (cached && cached.index.as_of === snapshot.as_of && now - cached.at < DELIVERY_FEED_CACHE_MS) {
    return Promise.resolve(cached.index);
  }
  return build(snapshot).then((index) => {
    cached = { at: Date.now(), index };
    return index;
  });
}