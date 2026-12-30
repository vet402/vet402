/**
 * A payment journal on disk: one JSON file per request, readable by the owner only.
 *
 * It holds the authorization's public facts (nonce, payer, payee, amount, validity) and never a signature or a key.
 * A record of a purchase that was answered is removed, unless the caller named the job, because only unresolved
 * payments have to hold the next call.
 */
import { DELIVERED_KEY_PREFIX, HOLD_UNNAMED_MS, recordIsWellFormed, REQUEST_KEY_PREFIX } from "./safe-pay-journal.js";
async function fileOf(dir, key) {
    const { join } = await import("node:path");
    const { createHash } = await import("node:crypto");
    // A mark has a name of its own, so it is found by age without being read, and `list()` never opens it.
    return join(dir, `${key.startsWith(DELIVERED_KEY_PREFIX) ? "done-" : ""}${createHash("sha256").update(key).digest("hex")}.json`);
}
const MARK_FILE_RE = /^done-[0-9a-f]{64}\.json$/;
/** Left behind by a process that ended in the middle of a write or of the clean-up. Nothing writes to such a name again. */
const MARK_LEFTOVER_RE = /^done-[0-9a-f]{64}\.json\.[0-9a-z.]+$/;
/** A mark is only compared by a call that was running at the delivery, so one that is older than a day goes. Never throws. */
async function dropOldMarks(dir) {
    const { link, readdir, rename, rm, stat } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const isOld = async (path) => Date.now() - (await stat(path)).mtimeMs > HOLD_UNNAMED_MS;
    const names = await readdir(dir).catch(() => []);
    for (const name of names) {
        const mark = MARK_FILE_RE.test(name);
        if (!mark && !MARK_LEFTOVER_RE.test(name))
            continue;
        const path = join(dir, name);
        try {
            if (!(await isOld(path)))
                continue;
            if (!mark) {
                await rm(path, { force: true });
                continue;
            }
            // Another process may write this mark right now. So the file is moved first and its age is read again there.
            const aside = `${path}.${process.pid}.${Math.random().toString(16).slice(2)}`;
            await rename(path, aside);
            // A new one goes back, unless an even newer one has taken its place.
            if (!(await isOld(aside)))
                await link(aside, path).catch(() => undefined);
            await rm(aside, { force: true });
        }
        catch {
            // Another process took it, or it stays until the next delivery.
        }
    }
}
/**
 * Keeps payment records in `dir`, which is created when missing. Processes that share the directory see each other's
 * payments. Two that start the same request at the same moment can still both sign.
 */
export function createFilePaymentJournal(dir) {
    if (typeof dir !== "string" || dir.trim() === "")
        throw new Error("invalid_payment_journal: pass a directory path");
    return {
        durable: () => true,
        get: async (key) => {
            const { readFile, rm, stat } = await import("node:fs/promises");
            const path = await fileOf(dir, key);
            let text;
            try {
                text = await readFile(path, "utf8");
            }
            catch (error) {
                const code = error?.code;
                if (code === "ENOENT" || code === "ENOTDIR")
                    return null;
                throw error;
            }
            let record = null;
            let broken = null;
            try {
                record = JSON.parse(text);
            }
            catch (error) {
                broken = error;
            }
            if (broken === null && recordIsWellFormed(record))
                return record;
            // A damaged file may stand for a live payment, so it stops the call. After the time a request is held for, it
            // cannot, and the file goes. A job the caller named stays stopped until the caller looks.
            const unnamed = key.startsWith(REQUEST_KEY_PREFIX) || key.startsWith(DELIVERED_KEY_PREFIX);
            if (unnamed && Date.now() - (await stat(path)).mtimeMs > HOLD_UNNAMED_MS) {
                await rm(path, { force: true });
                return null;
            }
            if (broken !== null)
                throw broken;
            return record;
        },
        put: async (key, record) => {
            const { chmod, mkdir, open, rename, rm, stat } = await import("node:fs/promises");
            try {
                const st = await stat(dir);
                if (!st.isDirectory()) {
                    const err = Object.assign(new Error(`ENOTDIR: not a directory, open '${dir}'`), { code: "ENOTDIR" });
                    throw err;
                }
            }
            catch (error) {
                const code = error?.code;
                if (code !== "ENOENT")
                    throw error;
            }
            const path = await fileOf(dir, key);
            const answered = record.state === "paid" &&
                record.delivered === true &&
                record.answerPending !== true &&
                key.startsWith(REQUEST_KEY_PREFIX);
            if (answered || record.state === "unsigned") {
                await rm(path, { force: true });
                return;
            }
            await mkdir(dir, { recursive: true, mode: 0o700 });
            const part = `${path}.${process.pid}.${Math.random().toString(16).slice(2)}`;
            const file = await open(part, "wx", 0o600);
            try {
                await file.writeFile(`${JSON.stringify(record)}\n`);
                await file.sync();
            }
            finally {
                await file.close();
            }
            await chmod(part, 0o600);
            await rename(part, path);
            if (key.startsWith(DELIVERED_KEY_PREFIX))
                await dropOldMarks(dir);
        },
        list: async () => {
            const { readdir, readFile, stat } = await import("node:fs/promises");
            const { join } = await import("node:path");
            let names;
            try {
                names = await readdir(dir);
            }
            catch (error) {
                const code = error?.code;
                if (code === "ENOENT" || code === "ENOTDIR")
                    return [];
                throw error;
            }
            const records = [];
            for (const name of names) {
                if (!/^[0-9a-f]{64}\.json$/.test(name))
                    continue;
                const path = join(dir, name);
                try {
                    const record = JSON.parse(await readFile(path, "utf8"));
                    if (!recordIsWellFormed(record))
                        throw new Error("payment_journal_damaged");
                    records.push(record);
                }
                catch (error) {
                    if (error?.code === "ENOENT")
                        continue;
                    // Which request a damaged file stands for is not known. After a day it can hold no live payment.
                    if (Date.now() - (await stat(path)).mtimeMs <= HOLD_UNNAMED_MS)
                        throw error;
                }
            }
            return records;
        },
    };
}
