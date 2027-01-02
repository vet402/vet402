import { encodeFunctionData, erc20Abi } from "viem";
import { nextAfter } from "./next-after.js";
import { planPull } from "./plan-pull.js";
import { revalidateTerms, termsId } from "./terms.js";
const TX = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const PULL_PHASES = ["none", "sent", "confirmed", "failed", "unknown"];
const PAY_PHASES = ["none", "sent", "settled", "rejected_before_send", "unknown"];
class Stop extends Error {
    reason;
    tx;
    constructor(reason, tx) {
        super(reason);
        this.reason = reason;
        this.tx = tx;
    }
}
/** Runs one call to the outside. A throw becomes a named stop. */
async function ask(reason, call) {
    try {
        return await call();
    }
    catch {
        throw new Stop(reason);
    }
}
function copyJob(raw) {
    const { id, units, pay_to, url } = raw;
    if (typeof id !== "string" || id === "" || typeof units !== "bigint" || units <= 0n || typeof url !== "string" || url === "" || typeof pay_to !== "string" || !ADDRESS.test(pay_to))
        throw new Stop("job_invalid");
    return { id, units, pay_to, url };
}
const txOk = (t) => t.tx === null ? t.phase !== "confirmed" && t.phase !== "failed" : TX.test(t.tx) && t.phase !== "none";
function recordOk(r) {
    return r.v === 1 && typeof r.terms_id === "string" && Number.isSafeInteger(r.rev) && r.rev >= 0 && PULL_PHASES.includes(r.pull.phase) && PULL_PHASES.includes(r.returned.phase) && PAY_PHASES.includes(r.pay.phase) &&
        txOk(r.pull) && txOk(r.returned) && (r.pull.units === null ? r.pull.phase !== "confirmed" : typeof r.pull.units === "bigint") && (r.pull.phase !== "confirmed" || r.pull.units === r.job.units) &&
        (r.pay.phase === "none" || r.pull.phase === "confirmed") && (r.returned.phase === "none" || r.pay.phase === "rejected_before_send");
}
const sameJob = (a, b) => a.id === b.id && a.units === b.units && a.pay_to.toLowerCase() === b.pay_to.toLowerCase() && a.url === b.url;
/** `nextAfter`, and the state of the money that goes back to the owner. A return that failed moved nothing and can be sent again. */
function nextOf(r) {
    const next = nextAfter({ pull: r.pull.phase, pay: r.pay.phase, pulledUnits: r.pull.units ?? "unknown" });
    if (next.step !== "return_to_owner" || r.returned.phase === "none" || r.returned.phase === "failed")
        return next;
    return { step: r.returned.phase === "confirmed" ? "done" : "ask_human" };
}
/**
 * Takes one purchase one step further and sends at most one thing. The caller repeats it while `next.step` is `pull`, `pay`
 * or `return_to_owner`. A transfer that was sent and has no receipt yet gives `ask_human`: a later call reads the receipt again
 * and never sends that transfer again. A return that was reverted moved nothing, so a later call may send it again.
 * `did` names the call that was made. Whether it went out is in `record`.
 * Every send is written to the store as `sent` first. When this process dies after that, or another one wrote first, the next
 * call finds `sent` and does not send again.
 */
export async function runOneStep(input, clock) {
    try {
        return await step(input, clock.nowMs);
    }
    catch (e) {
        if (e instanceof Stop)
            return { ok: false, reason: e.reason, ...(e.tx ? { tx: e.tx } : {}) };
        return { ok: false, reason: "unreadable_input" };
    }
}
async function step(input, nowMs) {
    const { store, chain, seller } = input;
    const terms = { ...input.terms };
    const terms_id = termsId(terms);
    const job = copyJob(input.job);
    const stored = structuredClone(await ask("store_unreadable", () => store.read(job.id)));
    if (stored !== null && !recordOk(stored))
        throw new Stop("record_invalid");
    if (stored !== null && !sameJob(stored.job, job))
        throw new Stop("job_changed");
    if (stored !== null && stored.terms_id !== terms_id)
        throw new Stop("terms_changed");
    let record = stored ?? { v: 1, rev: 0, terms_id, job, pull: { phase: "none", tx: null, units: null }, pay: { phase: "none", ref: null }, returned: { phase: "none", tx: null } };
    let rev = stored === null ? null : stored.rev;
    const save = async (change, tx) => {
        const next = { ...record, ...change, rev: (rev ?? 0) + 1 };
        let written = null;
        try {
            written = await store.compareAndSwap(rev, structuredClone(next));
        }
        catch {
            // Whether it was written is not known, so nothing is sent after it.
        }
        if (written !== true)
            throw new Stop(written === false ? "store_changed" : "store_unreadable", tx);
        record = next;
        rev = next.rev;
    };
    const done = (did) => ({ ok: true, did, next: nextOf(record), record: rev === null ? null : structuredClone(record) });
    /** Reads what became of a transfer that was sent. Null while there is no receipt. */
    const settle = async (tx, from, to) => {
        const receipt = await ask("receipt_unreadable", () => chain.receiptOf(tx));
        if (receipt === "reverted")
            return { phase: "failed", units: null };
        if (receipt !== "success")
            return null;
        const units = await ask("receipt_unreadable", () => chain.movedUnits(tx, { token: terms.token, from, to }));
        if (typeof units !== "bigint")
            throw new Stop("receipt_unreadable");
        return { phase: units === job.units ? "confirmed" : "unknown", units };
    };
    /** Sends a call that is already stored as sent. Null when it is not known whether it went out. */
    const send = async (call) => {
        try {
            const tx = await chain.send(call);
            return typeof tx === "string" && TX.test(tx) ? tx : null;
        }
        catch {
            return null;
        }
    };
    if (record.pull.phase === "sent" && record.pull.tx) {
        const now = await settle(record.pull.tx, terms.owner, terms.spender);
        if (now)
            await save({ pull: { ...record.pull, ...now } });
        return done(now ? "recorded" : "nothing");
    }
    if (record.returned.phase === "sent" && record.returned.tx) {
        const now = await settle(record.returned.tx, terms.spender, terms.owner);
        if (now)
            await save({ returned: { tx: record.returned.tx, phase: now.phase } });
        return done(now ? "recorded" : "nothing");
    }
    const next = nextOf(record);
    if (next.step === "pull") {
        const others = await ask("store_unreadable", () => store.others(job.id));
        const allowances = await ask("unknown_onchain_reads", () => chain.readAllowances());
        const plan = planPull({ terms, nowMs, snapshot: { ...allowances, priceUnits: job.units, spentUnits: others.spentUnits, inFlightPayment: others.inFlight !== false } });
        if (!plan.ok)
            throw new Stop(plan.reason);
        await save({ pull: { phase: "sent", tx: null, units: null } });
        const tx = await send(plan.call);
        await save({ pull: { phase: tx ? "sent" : "unknown", tx, units: null } }, tx ?? undefined);
        return done("sent_pull");
    }
    if (next.step === "pay") {
        if (!revalidateTerms(terms, nowMs).ok)
            return { ...done("nothing"), next: { step: "ask_human" } };
        await save({ pay: { phase: "sent", ref: null } });
        let pay = { phase: "unknown", ref: null };
        try {
            const answer = await seller.pay({ ...job });
            const { state } = answer;
            if (state === "rejected_before_send")
                pay = { phase: state, ref: null };
            else if (state === "settled" && typeof answer.ref === "string" && answer.ref !== "")
                pay = { phase: state, ref: answer.ref };
        }
        catch {
            // The payment may have gone out.
        }
        await save({ pay });
        return done("called_seller");
    }
    if (next.step === "return_to_owner") {
        await save({ returned: { phase: "sent", tx: null } });
        const tx = await send({ from: terms.spender, to: terms.token, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [terms.owner, next.units] }) });
        await save({ returned: { phase: tx ? "sent" : "unknown", tx } }, tx ?? undefined);
        return done("sent_return");
    }
    return done("nothing");
}
