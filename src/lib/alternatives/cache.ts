// ============================================================
// Process cache for the verdict alternatives index (F19). Same 300s TTL as
// the delivery feed export slot: one heavy read per interval, not per check.
//
// The check / presign / decision paths never wait for the index. A cold or
// stale cache starts one refresh in the background (kept alive until it ends)
// and the caller gets the last good index (or null, which means []). The heavy window SQL therefore
// never sits on the request path.
// ============================================================
import type { getDb } from "@/lib/db/client";
import { acquireExportSlot } from "@/lib/api/export-guard";
import { keepAliveUntilSettled } from "@/lib/util/after-response";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { readVerdictAlternativesIndex } from "./index-read";
import type { VerdictAlternativesIndex } from "./types";

export const VERDICT_ALTERNATIVES_CACHE_MS = 300_000;
/** Older than this, the index is not served at all (a seller may have stopped delivering). */
export const VERDICT_ALTERNATIVES_MAX_STALE_MS = 1_800_000;
/** After a failed or busy refresh, wait this long before trying again (no slot hammering). */
export const VERDICT_ALTERNATIVES_RETRY_MS = 30_000;

type Db = NonNullable<ReturnType<typeof getDb>>;

let cached: { at: number; data: VerdictAlternativesIndex } | null = null;
let inflight: Promise<void> | null = null;
let lastFailedAt = 0;
let loader: (db: Db) => Promise<VerdictAlternativesIndex | null> = load;

export function resetVerdictAlternativesCacheForTest(): void {
  cached = null;
  inflight = null;
  lastFailedAt = 0;
  loader = load;
}

export function seedVerdictAlternativesCacheForTest(data: VerdictAlternativesIndex, ageMs: number): void {
  cached = { at: Date.now() - ageMs, data };
  inflight = null;
}

/** Test hook: swap the DB read (null restores production). */
export function setVerdictAlternativesLoaderForTest(fn: ((db: Db) => Promise<VerdictAlternativesIndex | null>) | null): void {
  loader = fn ?? load;
}

/** Test hook: the refresh started by the last peek (null when none). */
export function verdictAlternativesRefreshForTest(): Promise<void> | null {
  return inflight;
}

async function load(db: Db): Promise<VerdictAlternativesIndex | null> {
  const slot = await acquireExportSlot();
  if (!slot.ok) return null;
  try {
    return await readVerdictAlternativesIndex(db);
  } finally {
    await slot.release();
  }
}

function startRefresh(db: Db): void {
  if (inflight) return;
  if (Date.now() - lastFailedAt < VERDICT_ALTERNATIVES_RETRY_MS) return;
  inflight = loader(db)
    .then((data) => {
      if (data) cached = { at: Date.now(), data };
      else lastFailedAt = Date.now();
    })
    .catch((error: unknown) => {
      lastFailedAt = Date.now();
      logServerErrorSafe("alternatives.index_refresh", error);
    })
    .finally(() => {
      inflight = null;
    });
  keepAliveUntilSettled(inflight);
}

/**
 * Returns the cached index without waiting for the DB. A missing or stale
 * index starts one background refresh. null means the caller returns [].
 */
export async function getVerdictAlternativesIndexCached(db: Db | null): Promise<VerdictAlternativesIndex | null> {
  if (!db) return null;
  const age = cached ? Date.now() - cached.at : Infinity;
  if (age >= VERDICT_ALTERNATIVES_CACHE_MS) startRefresh(db);
  if (cached && age < VERDICT_ALTERNATIVES_MAX_STALE_MS) return cached.data;
  return null;
}
