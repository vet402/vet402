import { PROTECT_TERMS_MIN_LEFT_SECONDS, type OriginTrust, type ProtectTerms } from "./match";
import { protectTermsDisplayEnabled, protectTermsFetchEnabled } from "./config";
import { loadProtectTermsSnapshot, type ProtectTermsSnapshotRow } from "./store";

let cached: { at: number; value: ProtectTerms | null } | null = null;
let cachedDisplay: { at: number; row: ProtectTermsSnapshotRow | null } | null = null;
const CACHE_MS = 60_000;

export type ProtectTermsDisplayRow = {
  terms: ProtectTerms;
  originTrust: Readonly<Record<string, string>>;
};

export type DisplayRead =
  | { ok: true; row: ProtectTermsDisplayRow }
  | { ok: false; kind: "unreadable" };

export function resetProtectTermsReadCacheForTests(): void {
  cached = null;
  cachedDisplay = null;
}

/** Cached read for cron/fetch paths. Returns null when FETCH is off, the row is expired, or items are empty. */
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

function displayRowOf(row: ProtectTermsSnapshotRow | null, nowMs: number): DisplayRead {
  // Terms too close to their end match no listing, and that must not read as "no seller has terms". Read against the clock
  // on every call, so a kept row and a fresh one answer the same.
  if (!row?.terms || row.terms.validUntil * 1000 - nowMs < PROTECT_TERMS_MIN_LEFT_SECONDS * 1000) return { ok: false, kind: "unreadable" };
  return { ok: true, row: { terms: row.terms, originTrust: row.originTrust } };
}

/**
 * Cached Protect terms for lane B. When display is off, returns null without touching the database.
 * When FETCH is off, returns null (no snapshot to read).
 */
export async function readProtectTermsForDisplay(nowMs = Date.now()): Promise<DisplayRead | null> {
  if (!protectTermsDisplayEnabled() || !protectTermsFetchEnabled()) return null;
  if (cachedDisplay && nowMs - cachedDisplay.at < CACHE_MS) return displayRowOf(cachedDisplay.row, nowMs);

  let row: ProtectTermsSnapshotRow | null = null;
  try {
    row = await loadProtectTermsSnapshot();
  } catch {
    // Kept as unreadable for the same minute, so a slow table is not asked again on every call.
  }
  cachedDisplay = { at: nowMs, row };
  return displayRowOf(row, nowMs);
}

export function originTrustFromSnapshot(map: Readonly<Record<string, string>>, origin: string): OriginTrust | null {
  const v = map[origin] ?? map[origin.toLowerCase()];
  if (v === "ALLOW" || v === "WARN" || v === "BLOCK" || v === "UNKNOWN") return v;
  return null;
}