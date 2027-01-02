import { addUtcDays, parseUtcDay } from "./utc-day.js";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function civilPrevDay(date: string): string | null {
  if (!DATE_RE.test(date) || parseUtcDay(date) === null) return null;
  return addUtcDays(date, -1);
}

export function localDateInZone(ms: number, timeZone: string): string | null {
  try {
    const fmt = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    const s = fmt.format(ms);
    return DATE_RE.test(s) ? s : null;
  } catch {
    return null;
  }
}