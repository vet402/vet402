import { checkAnswer, checkPurchase, nextDayActions, type DayConfig, type DayPurchase, type DaySummary } from "./day.js";
import { forecastSha256, isValidSafeInt } from "./forecast.js";
import { HistoryError, type ScoredStore } from "./history-file.js";
import type { AnswerResult, ProofAnchor } from "./types.js";

/** `shares` is the split before the first review. */
export type ScoredDayConfig = Omit<DayConfig, "last_review_ms">;
export type PayOutcome = Pick<DayPurchase, "state" | "paid_units" | "receipt_sha256" | "read">;
export type ScoredDayDeps = {
  pay(input: { shop: string; station: string; local_date: string; max_units: number }): Promise<PayOutcome>;
  /** What came of a payment whose outcome is open. `not_paid` only when it can no longer be paid, and `unknown` when it is not clear. */
  settle(purchase: DayPurchase): Promise<PayOutcome>;
  /** Null while the record is not anchored yet. */
  anchor(sha256: string): Promise<ProofAnchor | null>;
  observe(input: { station: string; local_date: string; from_ms: number; to_ms: number }): Promise<AnswerResult>;
};
export type DidEntry = { do: string; shop?: string; station?: string; local_date?: string; sha256?: string; result: string };
export type ScoredDayResult =
  | { ok: true; did: DidEntry[]; summary: DaySummary; stopped: "another_run" | "pay_unknown" | null }
  | { ok: false; did: DidEntry[]; problems: string[] };

/** A younger payment may still be running in another process, so it is left alone. */
const SETTLE_AFTER_MS = 10 * 60_000;

/** The purchase with its outcome. Anything that is not a clear outcome within the signed amount is `unknown`, at the full amount. */
async function withOutcome(p: DayPurchase, ask: () => Promise<PayOutcome>): Promise<DayPurchase> {
  try {
    const { state, paid_units, receipt_sha256, read } = await ask();
    const next = { ...p, state, paid_units, receipt_sha256, read };
    checkPurchase(next, Number.MAX_SAFE_INTEGER);
    if (state !== "in_flight" && state !== "unknown" && paid_units <= p.paid_units) return structuredClone(next);
  } catch {
    // Not clear.
  }
  return { ...p, state: "unknown", receipt_sha256: null, read: null };
}

/**
 * One run of a scored buyer: settle what is open, buy, then fix, anchor, observe and review. `nextDayActions` decides
 * all of it. A run can stop anywhere, and the next one goes on from the stored history. Nothing is paid before the
 * purchase is stored as `in_flight`, and a stored purchase is never paid again.
 */
export async function runScoredDay(input: { config: ScoredDayConfig; store: ScoredStore; deps: ScoredDayDeps; nowMs: () => number }): Promise<ScoredDayResult> {
  const { config, store, deps, nowMs } = input;
  const did: DidEntry[] = [];
  const plan = () => {
    const { history, reviews } = store.read();
    const last = reviews.at(-1);
    const p = nextDayActions({ config: { ...config, shares: last?.shares ?? config.shares, last_review_ms: last?.at_ms ?? config.started_ms }, history }, { nowMs: nowMs() });
    if (!p.ok) throw new HistoryError(p.problems[0]);
    return { ...p, reviews: reviews.length };
  };
  try {
    plan(); // Nothing is asked with settings or a history that cannot be used.
    for (const p of store.read().history.purchases) {
      if ((p.state !== "in_flight" && p.state !== "unknown") || nowMs() - p.at_ms < SETTLE_AFTER_MS) continue;
      const next = await withOutcome(p, () => deps.settle(structuredClone(p)));
      store.add({ kind: "purchase", purchase: next });
      did.push({ do: "settle", shop: p.shop, station: p.station, local_date: p.local_date, result: next.state });
    }

    let stopped: "another_run" | "pay_unknown" | null = null;
    for (const a of plan().actions) {
      if (a.do !== "buy") continue;
      const { shop, station, local_date, max_units } = a;
      const p: DayPurchase = { shop, station, local_date, at_ms: nowMs(), state: "in_flight", paid_units: max_units, receipt_sha256: null, read: null };
      if (!store.add({ kind: "purchase", purchase: p })) {
        stopped = "another_run";
        break;
      }
      const next = await withOutcome(p, () => deps.pay({ shop, station, local_date, max_units }));
      store.add({ kind: "purchase", purchase: next });
      did.push({ do: "buy", shop, station, local_date, result: next.state });
      if (next.state === "unknown") {
        stopped = "pay_unknown";
        break;
      }
    }

    const { actions, reviews } = plan();
    const toAnchor: string[] = [];
    for (const a of actions) {
      if (a.do === "fix") {
        const added = store.add({ kind: "forecast", forecast: a.forecast });
        if (added) toAnchor.push(forecastSha256(a.forecast));
        did.push({ do: "fix", station: a.forecast.question.station, sha256: forecastSha256(a.forecast), result: added ? "done" : "another_run" });
      } else if (a.do === "anchor") toAnchor.push(a.sha256);
    }
    for (const sha256 of toAnchor) {
      let found: ProofAnchor | null | "failed" = "failed";
      try {
        const got = await deps.anchor(sha256);
        if (got === null) found = null;
        else if (got.sha256 === sha256 && isValidSafeInt(got.anchored_at_ms, 0)) found = { sha256, anchored_at_ms: got.anchored_at_ms };
      } catch {
        // The next run asks again.
      }
      if (found && found !== "failed") store.add({ kind: "anchor", anchor: found });
      did.push({ do: "anchor", sha256, result: found === null ? "waiting" : found === "failed" ? "failed" : "done" });
    }
    for (const a of actions) {
      if (a.do === "observe") {
        const { station, local_date, from_ms, to_ms } = a;
        let answer: AnswerResult | null = null;
        try {
          answer = structuredClone(await deps.observe({ station, local_date, from_ms, to_ms }));
          checkAnswer(answer);
        } catch {
          answer = null; // The next run asks again.
        }
        if (answer?.status === "scored" || answer?.status === "unscored") store.add({ kind: "observation", station, local_date, answer });
        did.push({ do: "observe", station, local_date, result: answer?.status ?? "failed" });
      } else if (a.do === "review" && store.add({ kind: "review", n: reviews + 1, at_ms: nowMs(), shares: a.shares, reason: a.reason })) {
        did.push({ do: "review", result: a.reason });
      }
    }
    return { ok: true, did, summary: plan().summary, stopped };
  } catch (e) {
    return { ok: false, did, problems: [e instanceof HistoryError ? e.message : "run_failed"] };
  }
}
