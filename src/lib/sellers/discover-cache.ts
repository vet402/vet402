// ============================================================
// discoverSellerRefundPayTos のプロセス内 LRU（decision/cache.ts と同じ窓）。
// 鍵は host 小文字 + discover が読む network 集合（BASE_ROW と同じ）。
// Vercel ではインスタンス内だけ。横断は TTL（DECISION_CACHE_TTL_MS）待ち。
// ============================================================
import { LruCache } from "@/lib/util/lru-cache";

/** Must stay in sync with BASE_ROW in refund-reader.ts (`coalesce(pu.network,'') IN (...)`). */
export const DISCOVER_REFUND_NETWORKS_SCOPE = "eip155:8453|base|";

/** Same window as DECISION_CACHE_TTL_MS (src/lib/decision/cache.ts). */
export const DISCOVER_CACHE_TTL_MS = 5 * 60_000;

const CACHE_MAX_ENTRIES = 5_000;

/**
 * One host's payTo list — cap so a huge host cannot blow the LRU.
 * Worst case for the whole LRU is CACHE_MAX_ENTRIES x 16 KiB = 80 MB (was 320 MB at 64 KiB).
 * 256 lowercase 0x addresses are about 11.5 KB of JSON, so the byte cap is the backstop.
 */
export const DISCOVER_CACHE_MAX_ENTRY_BYTES = 16 * 1024;
export const DISCOVER_CACHE_MAX_PAYTOS = 256;

export type DiscoverRefundPayTosCacheEntry = { payTos: string[]; expiresAt: number };

export const discoverRefundPayTosCache = new LruCache<string, DiscoverRefundPayTosCacheEntry>(
  CACHE_MAX_ENTRIES,
);

export function discoverRefundPayTosCacheKey(host: string): string {
  return `${host.toLowerCase()}|${DISCOVER_REFUND_NETWORKS_SCOPE}`;
}

/** Same shape unstable_cache / check-seller would store (plain JSON). */
export function freezePayTosForDiscoverCache(payTos: string[]): string[] {
  return JSON.parse(JSON.stringify(payTos)) as string[];
}

export function discoverRefundPayTosEntryFitsCache(payTos: string[]): boolean {
  if (payTos.length > DISCOVER_CACHE_MAX_PAYTOS) return false;
  const frozen = freezePayTosForDiscoverCache(payTos);
  return Buffer.byteLength(JSON.stringify(frozen), "utf8") <= DISCOVER_CACHE_MAX_ENTRY_BYTES;
}

export function getCachedDiscoverRefundPayTos(host: string, nowMs: number = Date.now()): string[] | undefined {
  const key = discoverRefundPayTosCacheKey(host);
  const hit = discoverRefundPayTosCache.get(key);
  if (!hit) return undefined;
  if (hit.expiresAt <= nowMs) {
    discoverRefundPayTosCache.delete(key);
    return undefined;
  }
  return freezePayTosForDiscoverCache(hit.payTos);
}

export function setCachedDiscoverRefundPayTos(host: string, payTos: string[], nowMs: number = Date.now()): void {
  if (!discoverRefundPayTosEntryFitsCache(payTos)) return;
  const frozen = freezePayTosForDiscoverCache(payTos);
  discoverRefundPayTosCache.set(discoverRefundPayTosCacheKey(host), {
    payTos: frozen,
    expiresAt: nowMs + DISCOVER_CACHE_TTL_MS,
  });
}

export function invalidateDiscoverRefundPayTosCache(host?: string): void {
  if (!host) {
    discoverRefundPayTosCache.clear();
    return;
  }
  discoverRefundPayTosCache.delete(discoverRefundPayTosCacheKey(host));
}

export function __resetDiscoverRefundPayTosCacheForTests(): void {
  discoverRefundPayTosCache.clear();
}
