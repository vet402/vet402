const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MS_PER_DAY = 86_400_000;

export function parseUtcDay(day: string): number | null {
  if (!ISO_DAY_RE.test(day)) return null;
  const ms = Date.parse(`${day}T00:00:00.000Z`);
  if (!Number.isFinite(ms)) return null;
  if (new Date(ms).toISOString().slice(0, 10) !== day) return null;
  return ms;
}

/** UTC calendar day string, n days after day (n may be negative). */
export function addUtcDays(day: string, n: number): string | null {
  const start = parseUtcDay(day);
  if (start === null || !Number.isInteger(n)) return null;
  const ms = start + n * MS_PER_DAY;
  const out = new Date(ms).toISOString().slice(0, 10);
  return parseUtcDay(out) === ms ? out : null;
}