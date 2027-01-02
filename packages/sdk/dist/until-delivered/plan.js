const ATTEMPT_STATES = ["not_paid", "in_flight", "delivered", "not_delivered", "unknown"];
const REFUND_STATES = ["none", "promised", "sent", "final", "unknown"];
const text = (v) => typeof v === "string" && v !== "";
const time = (v) => Number.isSafeInteger(v) && v >= 0;
/** At most 78 digits: a uint256 has no more. */
const units = (v) => typeof v === "string" && /^(?:0|[1-9][0-9]{0,77})$/.test(v) ? BigInt(v) : null;
/** A hex address compares without case and with or without 0x. A base58 address keeps its case. */
const address = (v) => {
    if (typeof v !== "string")
        return null;
    if (/^(0x)?[0-9a-f]{40}$/i.test(v))
        return `0x${v.slice(-40).toLowerCase()}`;
    return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v) ? v : null;
};
const hostOf = (v) => {
    if (typeof v !== "string" || !URL.canParse(v))
        return null;
    const u = new URL(v);
    return u.protocol === "https:" && !u.username && !u.password ? u.hostname.replace(/\.$/, "") : null;
};
/** A hex hash compares without case and with or without 0x. */
const txKey = (tx) => (/^(0x)?[0-9a-f]{64}$/i.test(tx) ? tx.toLowerCase().replace(/^0x/, "") : tx);
const unique = (ids) => new Set(ids).size === ids.length;
function readable(goal, attempts, nowMs) {
    if (!time(nowMs) || !time(goal.deadline_ms) || !text(goal.id) || !text(goal.network) || !address(goal.token))
        return false;
    if (units(goal.total_units) === null || units(goal.max_per_call_units) === null)
        return false;
    if (!Number.isSafeInteger(goal.max_attempts) || goal.max_attempts < 1)
        return false;
    if (!attempts.every((a) => text(a.candidate_id)) || !unique(attempts.map((a) => a.candidate_id)))
        return false;
    return attempts.every((a) => {
        const paid = units(a.paid_units);
        if (!ATTEMPT_STATES.includes(a.state) || !address(a.pay_to) || hostOf(a.url) === null || paid === null)
            return false;
        if ((a.state === "not_paid") !== (paid === 0n))
            return false;
        const r = a.refund;
        return r === null || (REFUND_STATES.includes(r.state) && units(r.units) !== null && typeof r.tx === "string" && time(r.by_ms));
    });
}
/** Why the final refunds cannot be counted, or null. Counting one transfer twice would subtract it twice. */
function refundProblem(attempts) {
    const seen = new Set();
    for (const a of attempts) {
        if (a.refund?.state !== "final")
            continue;
        const back = units(a.refund.units);
        if (back === 0n || a.refund.tx === "")
            return "refund_unreadable";
        if (back > units(a.paid_units))
            return "refund_over_paid";
        if (seen.has(txKey(a.refund.tx)))
            return "refund_tx_reused";
        seen.add(txKey(a.refund.tx));
    }
    return null;
}
export function planNext(input, clock) {
    try {
        return plan(input.goal, input.attempts, input.candidates, clock.nowMs);
    }
    catch {
        return { next: "stop", reason: "invalid_input" };
    }
}
function plan(goal, attempts, candidates, nowMs) {
    if (!readable(goal, attempts, nowMs))
        return { next: "stop", reason: "invalid_input" };
    const problem = refundProblem(attempts);
    const sum = (of) => attempts.reduce((n, a) => n + of(a), 0n);
    const spent = sum((a) => units(a.paid_units)) - sum((a) => (a.refund?.state === "final" ? units(a.refund.units) : 0n));
    const left = units(goal.total_units) - spent;
    const amounts = problem ? {} : { spent_units: `${spent}`, remaining_units: `${left}` };
    const ask = (reason) => ({ next: "ask_human", reason, ...amounts });
    const wait = (until_ms, why) => ({ next: "wait", until_ms, why, ...amounts });
    const got = attempts.find((a) => a.state === "delivered");
    if (got)
        return { next: "done", candidate_id: got.candidate_id, ...amounts };
    // Everything a person has to settle comes before every wait.
    if (attempts.some((a) => a.state === "unknown"))
        return ask("attempt_unknown");
    if (problem)
        return ask(problem);
    const flying = attempts.some((a) => a.state === "in_flight");
    if (flying && nowMs >= goal.deadline_ms)
        return ask("attempt_late");
    const failed = attempts.filter((a) => a.state === "not_delivered");
    if (failed.some((a) => a.refund === null || a.refund.state === "unknown"))
        return ask("refund_unknown");
    const pending = failed.filter((a) => a.refund.state === "promised" || a.refund.state === "sent").map((a) => a.refund.by_ms);
    if (pending.some((by) => nowMs >= by))
        return ask("refund_late");
    if (flying)
        return wait(Math.min(goal.deadline_ms, ...pending), "in_flight");
    if (pending.length > 0)
        return wait(Math.min(...pending), "refund_pending");
    const stop = (reason) => ({ next: "stop", reason, ...amounts });
    if (attempts.filter((a) => a.state !== "not_paid").length >= goal.max_attempts)
        return stop("max_attempts");
    if (attempts.length >= goal.max_attempts * 3)
        return stop("max_tries");
    if (nowMs > goal.deadline_ms)
        return stop("deadline");
    // A candidate that cannot be read is left out: one bad row from a list must not stop the job.
    const rows = candidates.filter((c) => c !== null && typeof c === "object" && text(c.id));
    if (!unique(rows.map((c) => c.id)))
        return { next: "stop", reason: "invalid_input" };
    const payees = new Set(attempts.map((a) => address(a.pay_to)));
    const hosts = new Set(attempts.map((a) => hostOf(a.url)));
    const ids = new Set(attempts.map((a) => a.candidate_id));
    const usable = rows.filter((c) => {
        const payee = address(c.pay_to);
        const host = hostOf(c.url);
        return c.network === goal.network && address(c.token) === address(goal.token) && c.verdict === "ALLOW"
            && payee !== null && host !== null && !payees.has(payee) && !hosts.has(host) && !ids.has(c.id)
            && (units(c.price_units) ?? 0n) > 0n;
    });
    if (usable.length === 0)
        return stop("no_candidate");
    const cap = units(goal.max_per_call_units);
    const payable = usable.filter((c) => units(c.price_units) <= left && units(c.price_units) <= cap);
    const pick = payable.find((c) => c.refundable === true) ?? payable[0];
    if (!pick)
        return stop("budget");
    return { next: "buy", candidate_id: pick.id, max_units: pick.price_units, ...amounts };
}
