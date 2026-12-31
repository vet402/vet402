import type { ProtectTerms } from "./match";
import { protectTermsFetchEnabled } from "./config";
import { loadProtectTermsSnapshot } from "./store";

let cached: { at: number; value: ProtectTerms | null } | null = null;
const CACHE_MS = 60_000;

export function resetProtectTermsReadCacheForTests(): void {
  cached = null;
}

/** Cached read for display (lane B). Returns null when FETCH is off, the row is expired, or items are empty. */
export async function readProtectTermsCached(nowMs = Date.now()): Promise<ProtectTerms | null> {
  if (!protectTermsFetchEnabled()) return null;
  if (cached && nowMs - cached.at < CACHE_MS) return cached.value;

  const row = await loadProtectTermsSnapshot();
  if (!row?.terms || row.terms.items.length === 0) {
    cached = { at: nowMs, value: null };
    return null;
  }
  if (row.validUntil !== null && row.validUntil * 1000 <= nowMs) {
    cached = { at: nowMs, value: null };
    return null;
  }
  cached = { at: nowMs, value: row.terms };
  return row.terms;
}