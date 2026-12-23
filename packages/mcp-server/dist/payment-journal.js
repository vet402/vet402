/**
 * Where this server remembers signed payments across restarts.
 *
 * An MCP client starts this server again for each session, so memory alone would forget a payment whose answer was
 * lost. Default: one owner-only file per unresolved payment in `~/.vet402/payments`. The files hold the public
 * facts of an authorization (nonce, payer, payee, amount, validity) and never a key or a signature.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { access, constants, mkdir, stat } from "node:fs/promises";
/** A directory, or `off` to remember payments in memory only. */
export const PAYMENT_JOURNAL_ENV = "VET402_PAYMENT_JOURNAL";
const journals = new Map();
let memoryOnly = false;
export const JOURNAL_UNWRITABLE = `Not paid. Nothing was signed, because the record of the payment could not be written. Set ${PAYMENT_JOURNAL_ENV} to a directory this server can write to.`;
/** Said with every payment while the default directory cannot be written. Null when payments are kept on disk, or switched off on purpose. */
export function paymentJournalNote() {
    return memoryOnly
        ? "Payments are remembered in memory only, because ~/.vet402/payments cannot be written. After a restart this server could pay for the same request again. " +
            `Set ${PAYMENT_JOURNAL_ENV} to a directory it can write to.`
        : null;
}
async function readShape(dir) {
    try {
        const s = await stat(dir);
        return s.isDirectory() ? "ok" : "absent";
    }
    catch (error) {
        const code = error?.code;
        if (code === "ENOENT" || code === "ENOTDIR")
            return "absent";
        throw error;
    }
}
/**
 * Undefined when switched off. Nothing is loaded or created until a payment reads it, so a refused call does not load
 * the SDK. A directory the operator named must work, or the payment stops before the wallet signs. The default one
 * falls back to memory when it cannot be written, and the results say so.
 */
export function paymentJournalFromEnv(env) {
    const named = env[PAYMENT_JOURNAL_ENV]?.trim() ?? "";
    if (/^(off|0|false|none)$/i.test(named))
        return undefined;
    const dir = named !== "" ? named : join(homedir(), ".vet402", "payments");
    const known = journals.get(dir);
    if (known !== undefined)
        return known;
    let opened = null;
    const open = async () => {
        try {
            await mkdir(dir, { recursive: true, mode: 0o700 });
            await access(dir, constants.W_OK);
        }
        catch {
            if (named === "") {
                memoryOnly = true;
                console.error(`[vet402] ${paymentJournalNote()}`);
                return null;
            }
            throw new Error(`payment_journal_unwritable: ${PAYMENT_JOURNAL_ENV} names a directory this server cannot write to. Nothing was signed.`);
        }
        const { createFilePaymentJournal } = await import("@vet402/sdk");
        return createFilePaymentJournal(dir);
    };
    const files = () => (opened ??= open());
    const journal = {
        get: async (key) => {
            if (named !== "" && (await readShape(dir)) === "absent")
                return null;
            const onDisk = await files();
            if (onDisk === null)
                return null;
            return onDisk.get(key);
        },
        list: async () => {
            if (named !== "" && (await readShape(dir)) === "absent")
                return [];
            const onDisk = await files();
            if (onDisk === null)
                return [];
            if (typeof onDisk.list !== "function")
                throw new Error("journal_cannot_list");
            return onDisk.list();
        },
        put: async (key, record) => {
            if (named !== "" && (await readShape(dir)) === "absent") {
                throw new Error(`payment_journal_unwritable: ${PAYMENT_JOURNAL_ENV} names a directory this server cannot write to. Nothing was signed.`);
            }
            const onDisk = await files();
            if (onDisk === null) {
                if (named === "")
                    return;
                throw new Error(`payment_journal_unwritable: ${PAYMENT_JOURNAL_ENV} names a directory this server cannot write to. Nothing was signed.`);
            }
            await onDisk.put(key, record);
        },
    };
    // Tests only: payer-less earlier-payment lookup needs journal.list(); omit it to exercise journal_cannot_list.
    const built = env.VET402_PAYMENT_JOURNAL_STRIP_LIST === "1"
        ? { get: journal.get, put: journal.put }
        : journal;
    journals.set(dir, built);
    return built;
}
