// utm_source on a link to a page that counts it (TrackView withUtmSource). A listed name is sent and stored in
// site_events_daily.source. Any other value is dropped in the browser and again on the server. No imports, so the
// client bundle stays small.

export const UTM_SOURCES = ["x", "github", "npm", "linkedin", "discord", "telegram", "newsletter", "docs", "youtube"] as const;
export type UtmSource = (typeof UTM_SOURCES)[number];

const UTM_SOURCE_SET: ReadonlySet<string> = new Set(UTM_SOURCES);

/** The listed name for a utm_source tag, or null. */
export function utmSourceLabel(raw: unknown): UtmSource | null {
  if (typeof raw !== "string" || raw.length > 32) return null;
  const value = raw.trim().toLowerCase();
  return UTM_SOURCE_SET.has(value) ? (value as UtmSource) : null;
}
