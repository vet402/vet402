import { createHash, randomBytes } from "node:crypto";
import { closeSync, constants, fsyncSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import { isAbsolute, join } from "node:path";
const PULL = ["none", "sent", "confirmed", "failed", "unknown"];
const PAY = ["none", "sent", "settled", "rejected_before_send", "unknown"];
const NAME = /^([0-9a-f]{64})\.([1-9][0-9]{0,8})\.json$/;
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
const nameOf = (id) => createHash("sha256").update(id).digest("hex");
const code = (e) => e.code;
/**
 * A job store in one folder on one disk. Use one folder for one `termsId`.
 *
 * Every revision is its own file, `<sha256 of the job id>.<rev>.json`, and a file is never changed or removed.
 * `link` creates a name only when it does not exist, so of all processes that write the same revision exactly one wins.
 * There is no lock, so nothing is left behind when a process dies. A file that cannot be read is an error, never an empty store.
 */
export function fileStore(input) {
    const { folder, termsId } = input;
    if (!isAbsolute(folder))
        throw new Error("folder_not_absolute");
    words(termsId);
    /** The last revision of every job. Throws when a revision is missing in between. */
    const heads = () => {
        let names;
        try {
            names = readdirSync(folder);
        }
        catch (e) {
            if (code(e) === "ENOENT")
                return new Map();
            throw e;
        }
        const revs = new Map();
        for (const name of names) {
            const m = NAME.exec(name);
            if (m)
                revs.set(m[1], [...(revs.get(m[1]) ?? []), Number(m[2])]);
            else if (!/^\.[0-9a-f]{32}\.tmp$/.test(name))
                throw new Error("store_folder_has_other_files");
        }
        return new Map([...revs].map(([name, all]) => [name, valid(Math.max(...all), Math.max(...all) === all.length)]));
    };
    const load = (name, rev) => {
        const fd = openSync(join(folder, `${name}.${rev}.json`), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
            return parse(readFileSync(fd, "utf8"), termsId, name, rev);
        }
        finally {
            closeSync(fd);
        }
    };
    return {
        async read(id) {
            const rev = heads().get(nameOf(id));
            return rev === undefined ? null : load(nameOf(id), rev);
        },
        async compareAndSwap(expectedRev, next) {
            const name = nameOf(next.job.id);
            const rev = (expectedRev ?? 0) + 1;
            const text = JSON.stringify(next, (_k, v) => (typeof v === "bigint" ? String(v) : v));
            parse(text, termsId, name, rev); // What could not be read back is not written.
            mkdirSync(folder, { recursive: true, mode: 0o700 });
            if ((heads().get(name) ?? 0) !== rev - 1)
                return false;
            const tmp = join(folder, `.${randomBytes(16).toString("hex")}.tmp`);
            const fd = openSync(tmp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
            try {
                try {
                    valid(text, writeSync(fd, text) === Buffer.byteLength(text));
                    fsyncSync(fd);
                }
                finally {
                    closeSync(fd);
                }
                linkSync(tmp, join(folder, `${name}.${rev}.json`));
            }
            catch (e) {
                if (code(e) === "EEXIST")
                    return false;
                throw e;
            }
            finally {
                unlinkSync(tmp);
            }
            const dir = openSync(folder, constants.O_RDONLY);
            try {
                fsyncSync(dir);
            }
            finally {
                closeSync(dir);
            }
            return true;
        },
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
