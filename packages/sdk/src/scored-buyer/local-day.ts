const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MS_PER_HOUR = 3_600_000;

type CivilParts = { y: number; m: number; d: number; h: number; min: number; sec: number };

function isValidTimeZone(timeZone: string): boolean {
  try {
    Intl.DateTimeFormat("en-US", { timeZone }).format(0);
    return true;
  } catch {
    return false;
  }
}

function civilValid(y: number, m: number, d: number): boolean {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

function parseCivilDate(date: string): [number, number, number] | null {
  if (!DATE_RE.test(date)) return null;
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  const d = Number(date.slice(8, 10));
  if (!civilValid(y, m, d)) return null;
  return [y, m, d];
}

function civilAddDays(y: number, m: number, d: number, days: number): [number, number, number] | null {
  const t = new Date(Date.UTC(y, m - 1, d + days));
  const ny = t.getUTCFullYear();
  const nm = t.getUTCMonth() + 1;
  const nd = t.getUTCDate();
  if (!civilValid(ny, nm, nd)) return null;
  return [ny, nm, nd];
}

/** Making a formatter is slow, so one is made for a whole search. */
const clockOf = (timeZone: string): Intl.DateTimeFormat =>
  new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });

function partsAt(ms: number, clock: Intl.DateTimeFormat): CivilParts {
  const map = Object.fromEntries(clock.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  const hourRaw = map.hour ?? "0";
  const h = Number(hourRaw === "24" ? "0" : hourRaw);
  return {
    y: Number(map.year),
    m: Number(map.month),
    d: Number(map.day),
    h,
    min: Number(map.minute),
    sec: Number(map.second),
  };
}

function findLocalMidnight(y: number, m: number, d: number, timeZone: string): number | null {
  const approx = Date.UTC(y, m - 1, d, 12, 0, 0);
  const clock = clockOf(timeZone);
  const hits: number[] = [];
  for (let h = -36; h <= 36; h += 1) {
    const ms = approx + h * MS_PER_HOUR;
    if (ms % MS_PER_HOUR !== 0) continue;
    const p = partsAt(ms, clock);
    if (p.y === y && p.m === m && p.d === d && p.h === 0 && p.min === 0 && p.sec === 0) {
      hits.push(ms);
    }
  }
  if (hits.length !== 1) return null;
  return hits[0]!;
}

/** Local calendar day [start_ms, end_ms) in UTC ms; both ends on the hour. */
export function localDayWindow(
  date: string,
  timeZone: string,
): { start_ms: number; end_ms: number } | null {
  const civil = parseCivilDate(date);
  if (!civil || !isValidTimeZone(timeZone)) return null;
  const [y, m, d] = civil;
  const start_ms = findLocalMidnight(y, m, d, timeZone);
  if (start_ms === null || start_ms % MS_PER_HOUR !== 0) return null;
  const next = civilAddDays(y, m, d, 1);
  if (!next) return null;
  const end_ms = findLocalMidnight(next[0], next[1], next[2], timeZone);
  if (end_ms === null || end_ms % MS_PER_HOUR !== 0) return null;
  if (end_ms <= start_ms) return null;
  return { start_ms, end_ms };
}
