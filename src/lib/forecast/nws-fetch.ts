const NWS_PREFIX = "https://api.weather.gov/";
const MAX_PAGES = 10;
const PAGE_MAX_BYTES = 5 * 1024 * 1024;

export function observationsStartUrl(station: string, startIso: string, endIso: string): string {
  const params = new URLSearchParams({ start: startIso, end: endIso });
  return `${NWS_PREFIX}stations/${encodeURIComponent(station)}/observations?${params}`;
}

export function isAllowedNextUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.origin === "https://api.weather.gov" && u.username === "" && u.password === "";
  } catch {
    return false;
  }
}

export type PageFetchResult =
  | { ok: true; pages: string[]; pages_sha256: string[] }
  | { ok: false; reason: string };

export function oldestFeatureMs(pageJson: string): number | null {
  let v: unknown;
  try {
    v = JSON.parse(pageJson) as unknown;
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null) return null;
  const features = (v as { features?: unknown }).features;
  if (!Array.isArray(features)) return null;
  let min: number | null = null;
  for (const f of features) {
    if (typeof f !== "object" || f === null) continue;
    const ts = (f as { properties?: { timestamp?: unknown } }).properties?.timestamp;
    if (typeof ts !== "string") continue;
    const ms = Date.parse(ts);
    if (!Number.isFinite(ms)) continue;
    if (min === null || ms < min) min = ms;
  }
  return min;
}

export function paginationNext(pageJson: string): string | null {
  let v: unknown;
  try {
    v = JSON.parse(pageJson) as unknown;
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null) return null;
  const pagination = (v as { pagination?: { next?: unknown } }).pagination;
  if (typeof pagination !== "object" || pagination === null) return null;
  const next = pagination.next;
  return typeof next === "string" ? next : null;
}

export function coverageComplete(pages: readonly string[], start_ms: number): boolean {
  let oldest: number | null = null;
  for (const p of pages) {
    const t = oldestFeatureMs(p);
    if (t !== null && (oldest === null || t < oldest)) oldest = t;
  }
  return oldest !== null && oldest <= start_ms;
}

export { MAX_PAGES, PAGE_MAX_BYTES, NWS_PREFIX };