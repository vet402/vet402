import { createHash, randomBytes } from "node:crypto";
import { closeSync, constants, fsyncSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { checkAnswer, checkPurchase, type DayHistory, type DayPurchase } from "./day.js";
import { forecastSha256, isObject, isValidSafeInt, parseForecast, proofOf } from "./forecast.js";
import type { AnswerResult, Forecast, ProofAnchor, ShareEntry } from "./types.js";

export type HistoryRecord =
  | { kind: "purchase"; purchase: DayPurchase }
  | { kind: "forecast"; forecast: Forecast }
  | { kind: "anchor"; anchor: ProofAnchor }
  | { kind: "observation"; station: string; local_date: string; answer: AnswerResult }
  | { kind: "review"; n: number; at_ms: number; shares: readonly ShareEntry[]; reason: string };
export type StoredReview = Extract<HistoryRecord, { kind: "review" }>;
export type ScoredSnapshot = { history: DayHistory; reviews: StoredReview[] };
export type ScoredStore = { read(): ScoredSnapshot; add(record: HistoryRecord): boolean };

/** The stored history cannot be used, or a record does not fit it. The message is one of a few fixed words. */
export class HistoryError extends Error {}
function must(ok: unknown, word: string): asserts ok {
  if (!ok) throw new HistoryError(word);
}
const code = (e: unknown): string | undefined => (e as NodeJS.ErrnoException).code;
const sha = (...parts: (string | number)[]): string => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const byKey = <T>(key: (v: T) => string) => (a: T, b: T): number => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);

const FIELDS: Record<HistoryRecord["kind"], string> = {
  purchase: "kind,purchase", forecast: "forecast,kind", anchor: "anchor,kind", observation: "answer,kind,local_date,station", review: "at_ms,kind,n,reason,shares",
};
const sameBuy = (p: DayPurchase): string => sha(p.shop, p.station, p.local_date);

/** The file name of a record. `version` counts what is known about one purchase, and is 1 for everything else. */
function nameOf(r: HistoryRecord, version: number): string {
  if (r.kind === "purchase") return `purchase.${sameBuy(r.purchase)}.${version}.json`;
  if (r.kind === "forecast") return `forecast.${sha(r.forecast.question.station, r.forecast.question.start_ms, r.forecast.question.end_ms)}.json`;
  if (r.kind === "anchor") return `anchor.${r.anchor.sha256}.json`;
  if (r.kind === "observation") return `observation.${sha(r.station, r.local_date)}.json`;
  return `review.${r.n}.json`;
}

function parse(text: string): HistoryRecord {
  try {
    const r = JSON.parse(text) as HistoryRecord;
    must(isObject(r) && FIELDS[r.kind] === Object.keys(r).sort().join(), "history_invalid");
    if (r.kind === "purchase") checkPurchase(r.purchase, Number.MAX_SAFE_INTEGER);
    else if (r.kind === "forecast") must(parseForecast(r.forecast).ok, "history_invalid");
    else if (r.kind === "anchor") must(isObject(r.anchor) && Object.keys(r.anchor).sort().join() === "anchored_at_ms,sha256" && /^[0-9a-f]{64}$/.test(String(r.anchor.sha256)) && isValidSafeInt(r.anchor.anchored_at_ms, 0), "history_invalid");
    else if (r.kind === "observation") {
      checkAnswer(r.answer);
      // An answer that can still change is asked for again, so it is not stored.
      must(typeof r.station === "string" && typeof r.local_date === "string" && (r.answer.status === "scored" || r.answer.status === "unscored"), "history_invalid");
    } else must(isValidSafeInt(r.n, 1) && isValidSafeInt(r.at_ms, 0) && typeof r.reason === "string" && Array.isArray(r.shares), "history_invalid");
    return r;
  } catch {
    throw new HistoryError("history_invalid");
  }
}

/** `in_flight` comes first. An open outcome can become known, and a known one never changes. */
function checkNext(before: DayPurchase | undefined, next: DayPurchase): void {
  if (!before) return must(next.state === "in_flight", "purchase_out_of_order");
  const open = before.state === "in_flight" ? next.state !== "in_flight" : before.state === "unknown" && next.state !== "in_flight" && next.state !== "unknown";
  must(open && next.at_ms === before.at_ms, "purchase_out_of_order");
  must(next.state === "unknown" ? next.paid_units === before.paid_units : next.paid_units <= before.paid_units, "purchase_amount_grew");
}

/**
 * Everything a scored buyer knows, in one folder on one disk. One record is one file, made with `link` and never
 * changed or removed. Of all processes that write the same file exactly one wins, and there is no lock to leave behind.
 * A file that cannot be read is an error, never an empty history.
 */
export function scoredHistory(input: { folder: string }): ScoredStore {
  const { folder } = input;
  must(isAbsolute(folder), "folder_not_absolute");

  const load = (): { snapshot: ScoredSnapshot; buys: Map<string, DayPurchase[]> } => {
    let names: string[] = [];
    try {
      names = readdirSync(folder).sort();
    } catch (e) {
      if (code(e) !== "ENOENT") throw e;
    }
    const buys = new Map<string, DayPurchase[]>();
    const forecasts: Forecast[] = [];
    const anchors = new Map<string, ProofAnchor>();
    const observations: DayHistory["observations"][number][] = [];
    const reviews: StoredReview[] = [];
    for (const name of names) {
      if (/^\.[0-9a-f]{32}\.tmp$/.test(name)) continue;
      must(/^(purchase|forecast|anchor|observation|review)\.[0-9a-f.]+\.json$/.test(name), "history_other_file");
      const r = parse(readText(join(folder, name)));
      // The names are sorted, so the versions of one purchase come in order.
      const known = r.kind === "purchase" ? (buys.get(sameBuy(r.purchase)) ?? []) : [];
      must(name === nameOf(r, known.length + 1), "history_name_mismatch");
      if (r.kind === "purchase") {
        checkNext(known.at(-1), r.purchase);
        buys.set(sameBuy(r.purchase), [...known, r.purchase]);
      } else if (r.kind === "forecast") forecasts.push(r.forecast);
      else if (r.kind === "anchor") anchors.set(r.anchor.sha256, r.anchor);
      else if (r.kind === "observation") observations.push({ station: r.station, local_date: r.local_date, answer: r.answer });
      else reviews.push(r);
    }
    reviews.sort((a, b) => a.n - b.n);
    must(reviews.every((r, i) => r.n === i + 1), "history_review_missing");
    const rows = forecasts.map((forecast) => ({ forecast, anchor: anchors.get(forecastSha256(forecast)) ?? null }));
    must(rows.filter((r) => r.anchor).length === anchors.size && rows.every((r) => proofOf(r.forecast, r.anchor).ok), "history_anchor_alone");
    return {
      buys,
      snapshot: {
        history: {
          purchases: [...buys.values()].map((all) => all[all.length - 1]).sort(byKey((p) => `${String(p.at_ms).padStart(16, "0")} ${p.local_date} ${p.station} ${p.shop}`)),
          forecasts: rows,
          observations,
        },
        reviews,
      },
    };
  };

  return {
    read: () => load().snapshot,
    /** True when this call wrote the record. False when another one was there first, and then nothing changes. */
    add(record) {
      const text = JSON.stringify(record);
      const r = parse(text); // What could not be read back is not written.
      const { buys, snapshot } = load();
      let version = 1;
      if (r.kind === "purchase") {
        const known = buys.get(sameBuy(r.purchase)) ?? [];
        const last = known.at(-1);
        // Someone else was first: the same purchase was started, or its outcome is known already.
        if (last && (r.purchase.state === "in_flight" || (last.state !== "in_flight" && (last.state !== "unknown" || r.purchase.state === "unknown")))) return false;
        checkNext(last, r.purchase);
        version = known.length + 1;
      } else if (r.kind === "anchor") must(snapshot.history.forecasts.some((f) => forecastSha256(f.forecast) === r.anchor.sha256), "history_anchor_alone");
      else if (r.kind === "review") must(r.n <= snapshot.reviews.length + 1, "history_review_missing");
      return writeNew(folder, nameOf(r, version), text);
    },
  };
}

function readText(path: string): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

function writeNew(folder: string, name: string, text: string): boolean {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const tmp = join(folder, `.${randomBytes(16).toString("hex")}.tmp`);
  const fd = openSync(tmp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
  try {
    try {
      must(writeSync(fd, text) === Buffer.byteLength(text), "history_write_failed");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    linkSync(tmp, join(folder, name));
  } catch (e) {
    if (code(e) === "EEXIST") return false;
    throw e;
  } finally {
    unlinkSync(tmp);
  }
  const dir = openSync(folder, constants.O_RDONLY);
  try {
    fsyncSync(dir);
  } finally {
    closeSync(dir);
  }
  return true;
}
