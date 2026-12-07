// utm_source for waitlist sign-ups (2026-12-07). No imports, so the client form can use it
// without pulling the host parser (drizzle) into the page bundle.

const UTM_SOURCE_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** A utm_source tag, or null. Non-strings, blanks, and anything outside [A-Za-z0-9_-]{1,64} become null. */
export function cleanUtmSource(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  return UTM_SOURCE_RE.test(value) ? value : null;
}
