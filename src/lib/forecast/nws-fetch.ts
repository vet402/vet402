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

/** Report times of one page, in the order the source sent them. */
export function featureTimesMs(pageJson: string): number[] {
  let v: unknown;
  try {
    v = JSON.parse(pageJson) as unknown;
  } catch {
    return [];
  }
  if (typeof v !== "object" || v === null) return [];
  const features = (v as { features?: unknown }).features;
  if (!Array.isArray(features)) return [];
  const out: number[] = [];
  for (const f of features) {
    if (typeof f !== "object" || f === null) continue;
    const ts = (f as { properties?: { timestamp?: unknown } }).properties?.timestamp;
    const ms = typeof ts === "string" ? Date.parse(ts) : Number.NaN;
    if (Number.isFinite(ms)) out.push(ms);
  }
  return out;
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

/**
 * True when the pages hold every report from the window end back to its start. The source sends the newest report
 * first, so a report at or before the start means that nothing in the window is left on a later page. In any other
 * order that does not follow, and the pages are not taken as complete.
 */
export function coverageComplete(pages: readonly string[], start_ms: number): boolean {
  const times = pages.flatMap(featureTimesMs);
  for (let i = 1; i < times.length; i += 1) {
    if (times[i]! > times[i - 1]!) return false;
  }
  return times.length > 0 && times[times.length - 1]! <= start_ms;
}

export { MAX_PAGES, PAGE_MAX_BYTES, NWS_PREFIX };
