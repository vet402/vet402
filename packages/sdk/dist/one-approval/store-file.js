import { nameOf, revisionFiles } from "./revision-files.js";
const PULL = ["none", "sent", "confirmed", "failed", "unknown"];
const PAY = ["none", "sent", "settled", "rejected_before_send", "unknown"];
function fields(v, names) {
    if (typeof v !== "object" || v === null || Object.keys(v).sort().join() !== [...names].sort().join())
        throw new Error("store_row_invalid");
    return v;
}
function valid(v, ok) {
    if (!ok)
        throw new Error("store_row_invalid");
    return v;
}
const words = (v) => valid(v, typeof v === "string" && v !== "");
const amount = (v) => BigInt(valid(v, typeof v === "string" && /^(0|[1-9][0-9]{0,77})$/.test(v)));
const txOf = (v) => valid(v, v === null || (typeof v === "string" && /^0x[0-9a-fA-F]{64}$/.test(v)));
function parse(text, termsId, name, rev) {
    const top = fields(JSON.parse(text), ["v", "terms_id", "rev", "job", "pull", "pay", "returned"]);
    const job = fields(top.job, ["id", "units", "pay_to", "url"]);
    const pull = fields(top.pull, ["phase", "tx", "units"]);
    const pay = fields(top.pay, ["phase", "ref"]);
    const back = fields(top.returned, ["phase", "tx"]);
    valid(top, top.v === 1 && top.terms_id === termsId && top.rev === rev && nameOf(words(job.id)) === name);
    return {
        v: 1,
        rev,
        terms_id: termsId,
        job: { id: words(job.id), units: amount(job.units), pay_to: valid(job.pay_to, /^0x[0-9a-fA-F]{40}$/.test(String(job.pay_to))), url: words(job.url) },
        pull: { phase: valid(pull.phase, PULL.includes(pull.phase)), tx: txOf(pull.tx), units: pull.units === null ? null : amount(pull.units) },
        pay: { phase: valid(pay.phase, PAY.includes(pay.phase)), ref: pay.ref === null ? null : words(pay.ref) },
        returned: { phase: valid(back.phase, PULL.includes(back.phase)), tx: txOf(back.tx) },
    };
}
/** A job store in one folder on one disk: {@link revisionFiles} for jobs. Use one folder for one `termsId`. */
export function fileStore(input) {
    const termsId = words(input.termsId);
    const { heads, load, read, write } = revisionFiles(input.folder, (text, name, rev) => parse(text, termsId, name, rev));
    return {
        read,
        compareAndSwap: (expectedRev, next) => write(next.job.id, expectedRev, JSON.stringify(next, (_k, v) => (typeof v === "bigint" ? String(v) : v))),
        async others(id) {
            let spent = 0n;
            let inFlight = false;
            for (const [name, rev] of heads()) {
                if (name === nameOf(id))
                    continue;
                const { pull, pay, returned } = load(name, rev);
                if (pull.phase === "none" || pull.phase === "failed")
                    continue;
                // A pull whose outcome is open could be any amount, so the total is not known.
                if (pull.phase !== "confirmed" || pull.units === null)
                    spent = "unknown";
                else if (returned.phase !== "confirmed" && spent !== "unknown")
                    spent += pull.units;
                // With an unknown payment the money counts as spent. Every other open state can still move.
                if (pay.phase === "none" || pay.phase === "sent" || (pay.phase === "rejected_before_send" && returned.phase !== "confirmed"))
                    inFlight = true;
            }
            return { spentUnits: spent, inFlight };
        },
    };
}
