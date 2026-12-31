import { DELIVERY_FEED_CACHE_MS } from "@/lib/delivery/sellers-feed-cache";
import type { DeliveryFeedSnapshot } from "@/lib/delivery/sellers-feed";
import type { CatalogDiscoveryRow } from "./map-resource";

export type DiscoveryColumnEntry = {
  readonly endpointId: string;
  readonly url: string;
  readonly method: string;
  readonly network: string | null;
  readonly catalog: CatalogDiscoveryRow;
  readonly vet402: {
    delivered_30d: number;
    paid_attempts_30d: number;
    last_delivered_at: string | null;
    record_url: string;
  };
};

export type DiscoveryResourcesColumn = {
  as_of: string;
  entries: readonly DiscoveryColumnEntry[];
};

let cached: { as_of: string; at: number; column: DiscoveryResourcesColumn } | null = null;
let inflight: { as_of: string; promise: Promise<DiscoveryResourcesColumn> } | null = null;
let columnBuildCount = 0;

export function discoveryResourcesColumnBuildCount(): number {
  return columnBuildCount;
}

export function resetDiscoveryResourcesCacheForTest(): void {
  cached = null;
  inflight = null;
  columnBuildCount = 0;
}

export function seedDiscoveryResourcesColumnForTest(column: DiscoveryResourcesColumn, cachedAgeMs: number): void {
  cached = { as_of: column.as_of, at: Date.now() - cachedAgeMs, column };
  inflight = null;
}

export function getDiscoveryResourcesColumnCached(
  snapshot: DeliveryFeedSnapshot,
  build: (snapshot: DeliveryFeedSnapshot) => Promise<DiscoveryResourcesColumn>,
): Promise<DiscoveryResourcesColumn> {
  const now = Date.now();
  if (cached && cached.as_of === snapshot.as_of && now - cached.at < DELIVERY_FEED_CACHE_MS) {
    return Promise.resolve(cached.column);
  }
  if (inflight && inflight.as_of === snapshot.as_of) return inflight.promise;
  const promise = (async () => {
    columnBuildCount += 1;
    const column = await build(snapshot);
    cached = { as_of: snapshot.as_of, at: Date.now(), column };
    return column;
  })();
  inflight = { as_of: snapshot.as_of, promise };
  void promise.finally(() => {
    if (inflight?.promise === promise) inflight = null;
  });
  return promise;
}