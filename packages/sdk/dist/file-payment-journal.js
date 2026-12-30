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
async function isOld(path) {
    const { stat } = await import("node:fs/promises");
    return Date.now() - (await stat(path)).mtimeMs > HOLD_UNNAMED_MS;
}
/** Removes a file that nobody has written for a day. */
async function dropIfOld(path) {
    const { link, rename, rm } = await import("node:fs/promises");
    if (!(await isOld(path)))
        return;
    // Another process may write this file right now. So it is moved first and its age is read again there.
    const aside = `${path}.${process.pid}.${Math.random().toString(16).slice(2)}`;
    await rename(path, aside);
    // A new one goes back, unless an even newer one has taken its place.
    if (!(await isOld(aside))) {
        try {
            await link(aside, path);
        }
        catch (error) {
            // Some file systems have no links.
            if (error?.code !== "EEXIST")
                await rename(aside, path);
        }
    }
    await rm(aside, { force: true });
}
/** A mark is only compared by a call that was running at the delivery, so one that is older than a day goes. Never throws. */
async function dropOldMarks(dir) {
    const { readdir } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const names = await readdir(dir).catch(() => []);
    for (const name of names) {
        const mark = MARK_FILE_RE.test(name);
        if (!mark && !MARK_LEFTOVER_RE.test(name))
            continue;
        const path = join(dir, name);
        try {
            if (!(await isOld(path)))
                continue;
            // A call that writes this mark holds the same lock, so its mark is never out of its place.
            if (mark)
                await withRecordLock(dir, path, () => dropIfOld(path), 0);
            else
                await dropIfOld(path);
        }
        catch {
            // Another process took it, or it stays until the next delivery.
        }
    }
}
/** Throws when something else than a directory is there. */
async function assertDirectory(dir) {
    const { stat } = await import("node:fs/promises");
    try {
        if (!(await stat(dir)).isDirectory()) {
            throw Object.assign(new Error(`ENOTDIR: not a directory, open '${dir}'`), { code: "ENOTDIR" });
        }
    }
    catch (error) {
        if (error?.code !== "ENOENT")
            throw error;
    }
}
/** Creates the directory when it is missing. */
async function makeDir(dir) {
    const { mkdir } = await import("node:fs/promises");
    await assertDirectory(dir);
    await mkdir(dir, { recursive: true, mode: 0o700 });
}
/** Writes the record in one step: a reader sees the old one or the new one. */
async function writeRecord(path, record) {
    const { chmod, open, rename } = await import("node:fs/promises");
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
}
/** No payment is behind it, or the payment is over and holds nothing. */
function isOver(key, record) {
    if (record.state === "unsigned")
        return true;
    return record.state === "paid" && record.delivered === true && record.answerPending !== true && key.startsWith(REQUEST_KEY_PREFIX);
}
/**
 * Reads, compares and writes one record while no other call of this package does. The lock is a file next to the record.
 * One that is left over from a process that ended is taken over, and one of another computer after a day.
 */
async function withRecordLock(dir, path, task, waitMs) {
    const { withFileLock } = await import("./file-spend-ledger.js");
    const lock = `${path}.lock`;
    for (const file of [lock, `${lock}.reclaim`])
        await dropIfOld(file).catch(() => undefined);
    return withFileLock(dir, lock, task, waitMs);
}
/**
 * Keeps payment records in `dir`, which is created when missing. Processes that share the directory see each other's
 * payments, and of two that start the same request at the same moment one signs.
 */
export function createFilePaymentJournal(dir) {
    if (typeof dir !== "string" || dir.trim() === "")
        throw new Error("invalid_payment_journal: pass a directory path");
    const get = async (key) => {
        const { readFile } = await import("node:fs/promises");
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
        // cannot, and the next record is written over it. A job the caller named stays stopped until the caller looks.
        const unnamed = key.startsWith(REQUEST_KEY_PREFIX) || key.startsWith(DELIVERED_KEY_PREFIX);
        if (unnamed && (await isOld(path)))
            return null;
        if (broken !== null)
            throw broken;
        return record;
    };
    return {
        durable: () => true,
        get,
        put: async (key, record) => {
            const { rm } = await import("node:fs/promises");
            const path = await fileOf(dir, key);
            if (isOver(key, record)) {
                await assertDirectory(dir);
                await rm(path, { force: true });
                return;
            }
            await makeDir(dir);
            if (!key.startsWith(DELIVERED_KEY_PREFIX))
                return writeRecord(path, record);
            await withRecordLock(dir, path, () => writeRecord(path, record));
            await dropOldMarks(dir);
        },
        create: async (key, record, after) => {
            await makeDir(dir);
            const path = await fileOf(dir, key);
            return withRecordLock(dir, path, async () => {
                const stored = await get(key);
                if (stored !== null && stored.nonce !== after)
                    return false;
                await writeRecord(path, record);
                return true;
            });
        },
        swap: async (key, record, nonce) => {
            const { rm } = await import("node:fs/promises");
            await makeDir(dir);
            const path = await fileOf(dir, key);
            return withRecordLock(dir, path, async () => {
                if ((await get(key))?.nonce !== nonce)
                    return false;
                if (isOver(key, record))
                    await rm(path, { force: true });
                else
                    await writeRecord(path, record);
                return true;
            });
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
