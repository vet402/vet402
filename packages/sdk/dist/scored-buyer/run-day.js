import { checkAnswer, checkPurchase, nextDayActions } from "./day.js";
import { forecastSha256, isValidSafeInt } from "./forecast.js";
import { HistoryError } from "./history-file.js";
/** A younger payment may still be running in another process, so it is left alone. */
const SETTLE_AFTER_MS = 10 * 60_000;
/** The purchase with its outcome. Anything that is not a clear outcome within the signed amount is `unknown`, at the full amount. */
async function withOutcome(p, ask) {
    try {
        const { state, paid_units, receipt_sha256, read } = await ask();
        const next = { ...p, state, paid_units, receipt_sha256, read };
        checkPurchase(next, Number.MAX_SAFE_INTEGER);
        if (state !== "in_flight" && state !== "unknown" && paid_units <= p.paid_units)
            return structuredClone(next);
    }
    catch {
        // Not clear.
    }
    return { ...p, state: "unknown", receipt_sha256: null, read: null };
}
/**
 * One run of a scored buyer: settle what is open, buy, then fix, anchor, observe and review. `nextDayActions` decides
 * all of it. A run can stop anywhere, and the next one goes on from the stored history. Nothing is paid before the
 * purchase is stored as `in_flight`, and a stored purchase is never paid again.
 */
export async function runScoredDay(input) {
    const { config, store, deps, nowMs } = input;
    const did = [];
    const plan = () => {
        const { history, reviews } = store.read();
        const last = reviews.at(-1);
        const p = nextDayActions({ config: { ...config, shares: last?.shares ?? config.shares, last_review_ms: last?.at_ms ?? config.started_ms }, history }, { nowMs: nowMs() });
        if (!p.ok)
            throw new HistoryError(p.problems[0]);
        return { ...p, reviews: reviews.length };
    };
    try {
        plan(); // Nothing is asked with settings or a history that cannot be used.
        for (const p of store.read().history.purchases) {
            if ((p.state !== "in_flight" && p.state !== "unknown") || nowMs() - p.at_ms < SETTLE_AFTER_MS)
                continue;
            const next = await withOutcome(p, () => deps.settle(structuredClone(p)));
            store.add({ kind: "purchase", purchase: next });
            did.push({ do: "settle", shop: p.shop, station: p.station, local_date: p.local_date, result: next.state });
        }
        let stopped = null;
        for (const a of plan().actions) {
            if (a.do !== "buy")
                continue;
            const { shop, station, local_date, max_units } = a;
            const p = { shop, station, local_date, at_ms: nowMs(), state: "in_flight", paid_units: max_units, receipt_sha256: null, read: null };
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
        const toAnchor = [];
        for (const a of actions) {
            if (a.do === "fix") {
                const added = store.add({ kind: "forecast", forecast: a.forecast });
                if (added)
                    toAnchor.push(forecastSha256(a.forecast));
                did.push({ do: "fix", station: a.forecast.question.station, sha256: forecastSha256(a.forecast), result: added ? "done" : "another_run" });
            }
            else if (a.do === "anchor")
                toAnchor.push(a.sha256);
        }
        for (const sha256 of toAnchor) {
            let found = "failed";
            try {
                const got = await deps.anchor(sha256);
                if (got === null)
                    found = null;
                else if (got.sha256 === sha256 && isValidSafeInt(got.anchored_at_ms, 0))
                    found = { sha256, anchored_at_ms: got.anchored_at_ms };
            }
            catch {
                // The next run asks again.
            }
            if (found && found !== "failed")
                store.add({ kind: "anchor", anchor: found });
            did.push({ do: "anchor", sha256, result: found === null ? "waiting" : found === "failed" ? "failed" : "done" });
        }
        for (const a of actions) {
            if (a.do === "observe") {
                const { station, local_date, from_ms, to_ms } = a;
                let answer = null;
                try {
                    answer = structuredClone(await deps.observe({ station, local_date, from_ms, to_ms }));
                    checkAnswer(answer);
                }
                catch {
                    answer = null; // The next run asks again.
                }
                if (answer?.status === "scored" || answer?.status === "unscored")
                    store.add({ kind: "observation", station, local_date, answer });
                did.push({ do: "observe", station, local_date, result: answer?.status ?? "failed" });
            }
            else if (a.do === "review" && store.add({ kind: "review", n: reviews + 1, at_ms: nowMs(), shares: a.shares, reason: a.reason })) {
                did.push({ do: "review", result: a.reason });
            }
        }
        return { ok: true, did, summary: plan().summary, stopped };
    }
    catch (e) {
        return { ok: false, did, problems: [e instanceof HistoryError ? e.message : "run_failed"] };
    }
}
