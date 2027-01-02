import { jcsSha256Hex } from "../../role-decision.js";
import { isObject, isValidSafeInt } from "../forecast.js";
import type { Kind, Window } from "../kind.js";
import { localDayWindow } from "../local-day.js";
import type { AnswerResult } from "../types.js";

const ZONE = "Europe/Berlin";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SUBJECT = /^EUR-(USD|JPY|GBP)$/;

const iso = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** Easter Sunday in the Gregorian calendar (Meeus, Jones and Butcher), as UTC midnight. */
function easter(y: number): number {
  const a = y % 19;
  const b = Math.floor(y / 100);
  const c = y % 100;
  const g = Math.floor((8 * b + 13) / 25);
  const h = (19 * a + b - Math.floor(b / 4) - g + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return Date.UTC(y, Math.floor(n / 31) - 1, (n % 31) + 1);
}

/** A day on which the European Central Bank publishes: Monday to Friday, without the closing days of TARGET. */
export function isBankDay(date: string): boolean {
  const ms = Date.parse(date);
  if (Number.isNaN(ms) || iso(ms) !== date) return false;
  const day = new Date(ms).getUTCDay();
  const sunday = easter(new Date(ms).getUTCFullYear());
  return day !== 0 && day !== 6 && !["01-01", "05-01", "12-25", "12-26"].includes(date.slice(5)) && ms !== sunday - 2 * DAY && ms !== sunday + DAY;
}

/** From local midnight until 16:00, when the rates are out. The clock only changes on Sundays, so this is 16 hours. */
function windowOf(date: string): Window | null {
  const day = localDayWindow(date, ZONE);
  return day && isBankDay(date) ? { start_ms: day.start_ms, end_ms: day.start_ms + 16 * HOUR } : null;
}

/** Whole steps: 0.01 yen, and 0.0001 of the others, so a miss weighs about the same for each pair. */
function steps(quote: string, rate: number): number | null {
  const n = Math.round(rate * (quote === "JPY" ? 100 : 10_000));
  return isValidSafeInt(n, ...fxReference.values) ? n : null;
}

/** The euro reference rate that the European Central Bank publishes on a bank day. */
export const fxReference: Kind = {
  name: "fx_reference",
  answer_source: "ecb-eurofxref",
  subject: SUBJECT,
  timeZone: (subject) => (SUBJECT.test(subject) ? ZONE : null),
  window: (subject, date) => (SUBJECT.test(subject) ? windowOf(date) : null),
  target(nowMs) {
    let ms = Date.parse(new Intl.DateTimeFormat("en-CA", { timeZone: ZONE }).format(nowMs)) + DAY;
    while (!isBankDay(iso(ms))) ms += DAY;
    return iso(ms);
  },
  values: [1, 1_000_000],
  hours: [16, 16],
  /** One shape: {"base":"EUR","quote":"USD","date":"2027-02-03","rate":1.0845}. */
  read({ body, subject, date }) {
    if (!isObject(body) || typeof body.rate !== "number") return { ok: false, problem: "unsupported_shape" };
    const quote = SUBJECT.exec(subject)?.[1];
    if (quote === undefined || body.base !== "EUR" || body.quote !== quote) return { ok: false, problem: "pair_mismatch" };
    const w = windowOf(date);
    if (!isBankDay(date)) return { ok: false, problem: "not_a_bank_day" };
    if (w === null || body.date !== date) return { ok: false, problem: "date_mismatch" };
    const value_dc = steps(quote, body.rate);
    return value_dc === null ? { ok: false, problem: "value_out_of_range" } : { ok: true, value_dc, period_start_ms: w.start_ms, period_end_ms: w.end_ms };
  },
};

// The bank's file as it is written: one envelope, the days one after the other, and nothing else between them.
const FILE_START = /^<\?xml [^?<>]*\?>\s*<gesmes:Envelope\b[^<>]*>\s*<gesmes:subject>[^<>]*<\/gesmes:subject>\s*<gesmes:Sender>\s*<gesmes:name>[^<>]*<\/gesmes:name>\s*<\/gesmes:Sender>\s*<Cube>/;
const FILE_END = /<\/Cube>\s*<\/gesmes:Envelope>$/;
const ONE_DAY = /\s*<Cube time=["'](\d{4}-\d{2}-\d{2})["']>([^]*?)<\/Cube>\s*/y;
const ONE_RATE = /\s*<Cube currency=["']([A-Z]{3})["'] rate=["'](\d+(?:\.\d+)?)["']\s*\/>\s*/y;

/** Every match of `part` from the first character to the last. Null when anything is left over or a key comes twice. */
function allOf(part: RegExp, text: string): Map<string, string> | null {
  const found = new Map<string, string>();
  let at = 0;
  while (at < text.length) {
    part.lastIndex = at;
    const m = part.exec(text);
    if (m === null || found.has(m[1]!)) return null;
    found.set(m[1]!, m[2]!);
    at = part.lastIndex;
  }
  return found.size > 0 ? found : null;
}

/** The days of the bank's file and their rates as written, or null when this is not the whole file in that form. */
function readXml(xml: string): Map<string, Map<string, string>> | null {
  const text = xml.trim();
  const start = FILE_START.exec(text)?.[0].length;
  const end = FILE_END.exec(text)?.index;
  const inner = start === undefined || end === undefined || end < start ? null : allOf(ONE_DAY, text.slice(start, end));
  if (inner === null) return null;
  const days = new Map<string, Map<string, string>>();
  for (const [date, body] of inner) {
    const rates = allOf(ONE_RATE, body);
    if (rates === null) return null;
    days.set(date, rates);
  }
  return days;
}

/**
 * The rate of one day, from the text of https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml. The caller fetches it.
 * A day that is missing between two published days has no answer.
 */
export function ecbAnswer(input: { xml: string; subject: string; date: string; now_ms: number; fetched_at_ms: number }): AnswerResult {
  const { xml, subject, date, now_ms, fetched_at_ms } = input;
  const quote = SUBJECT.exec(subject)?.[1];
  const w = quote === undefined ? null : windowOf(date);
  if (w === null || !isValidSafeInt(now_ms) || !isValidSafeInt(fetched_at_ms) || fetched_at_ms > now_ms) return { status: "incomplete" };
  if (now_ms < w.end_ms + 3 * HOUR) return { status: "pending" };
  const days = fetched_at_ms < w.end_ms + 3 * HOUR || typeof xml !== "string" ? null : readXml(xml);
  if (days === null) return { status: "incomplete" };
  const rates = days.get(date);
  if (rates) {
    const rate = rates.get(quote!);
    const value_dc = rate === undefined ? null : steps(quote!, Number(rate));
    return value_dc === null ? { status: "incomplete" } : { status: "scored", value_dc, rows_sha256: jcsSha256Hex([{ date, quote: quote!, rate: rate! }]), rows_count: 1, fetched_at_ms };
  }
  const known = [...days.keys()];
  if (!known.some((d) => d < date)) return { status: "incomplete" };
  return known.some((d) => d > date) ? { status: "unscored", reason: "gap" } : { status: "pending" };
}
