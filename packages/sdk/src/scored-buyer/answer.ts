import { jcsSha256Hex } from "../role-decision.js";
import { isObject, isValidSafeInt } from "./forecast.js";
import type { AnswerResult, ObservationRow, TempMaxQuestion } from "./types.js";

const MS_PER_HOUR = 3_600_000;
const GAP_LIMIT_MS = 2 * MS_PER_HOUR;
const PENDING_AFTER_END_MS = 3 * MS_PER_HOUR;
const TOO_LATE_AFTER_START_MS = 6 * 86_400_000;

function readableRows(rows: unknown): boolean {
  if (!Array.isArray(rows)) return false;
  for (const r of rows) {
    if (!isObject(r) || !isValidSafeInt(r.t_ms) || !isValidSafeInt(r.value_dc)) return false;
  }
  return true;
}

function inWindow(t_ms: number, q: TempMaxQuestion): boolean {
  return t_ms >= q.start_ms && t_ms < q.end_ms;
}

function windowRows(rows: readonly ObservationRow[], q: TempMaxQuestion): ObservationRow[] {
  return rows.filter((r) => inWindow(r.t_ms, q));
}

function hasConflict(rows: readonly ObservationRow[]): boolean {
  const byT = new Map<number, number>();
  for (const r of rows) {
    const prev = byT.get(r.t_ms);
    if (prev === undefined) byT.set(r.t_ms, r.value_dc);
    else if (prev !== r.value_dc) return true;
  }
  return false;
}

function hasGap(q: TempMaxQuestion, rows: readonly ObservationRow[]): boolean {
  const times = [q.start_ms, ...rows.map((r) => r.t_ms), q.end_ms].sort((a, b) => a - b);
  for (let i = 1; i < times.length; i += 1) {
    if (times[i]! - times[i - 1]! > GAP_LIMIT_MS) return true;
  }
  return false;
}

/**
 * The caller keeps the first scored or unscored answer for good. pending and incomplete are asked again.
 */
export function answerOf(input: {
  question: TempMaxQuestion;
  rows: readonly ObservationRow[];
  complete: boolean;
  now_ms: number;
  fetched_at_ms: number;
}): AnswerResult {
  if (!isObject(input as unknown)) return { status: "incomplete" };
  const { question, rows, complete, now_ms, fetched_at_ms } = input;
  // Input that cannot be read never fixes an answer.
  if (!isObject(question) || !isValidSafeInt(question.start_ms) || !isValidSafeInt(question.end_ms)) {
    return { status: "incomplete" };
  }
  const endGrace = question.end_ms + PENDING_AFTER_END_MS;

  if (!isValidSafeInt(now_ms) || !isValidSafeInt(fetched_at_ms) || fetched_at_ms > now_ms) return { status: "incomplete" };
  if (now_ms < endGrace) return { status: "pending" };
  // Rows fetched before the wait ended can miss late reports.
  if (complete !== true || fetched_at_ms < endGrace) return { status: "incomplete" };
  if (now_ms > question.start_ms + TOO_LATE_AFTER_START_MS) {
    return { status: "unscored", reason: "too_late" };
  }
  if (!readableRows(rows)) return { status: "incomplete" };

  const win = windowRows(rows, question);
  if (hasConflict(win)) return { status: "unscored", reason: "conflict" };
  if (hasGap(question, win)) return { status: "unscored", reason: "gap" };

  let value_dc = Number.NEGATIVE_INFINITY;
  for (const r of win) {
    if (r.value_dc > value_dc) value_dc = r.value_dc;
  }
  if (win.length === 0) {
    return { status: "unscored", reason: "gap" };
  }

  const canonical = win.map((r) => ({ t_ms: r.t_ms, value_dc: r.value_dc }));
  return {
    status: "scored",
    value_dc,
    rows_sha256: jcsSha256Hex(canonical),
    rows_count: win.length,
    fetched_at_ms,
  };
}
