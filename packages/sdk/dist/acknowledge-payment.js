/**
 * Clear `answerPending` after the caller received the answer (MCP stdio write finished).
 */
import { acknowledgeLiveByNonce } from "./payment-guard.js";
import { recordIsWellFormed } from "./safe-pay-journal.js";
async function ackJournalRow(journal, key, nonce) {
    let stored;
    try {
        stored = await journal.get(key);
    }
    catch {
        return false;
    }
    if (!recordIsWellFormed(stored) || stored.nonce !== nonce || stored.answerPending !== true)
        return false;
    const cleared = { ...stored, answerPending: false };
    try {
        await journal.put(key, cleared);
        return true;
    }
    catch {
        return false;
    }
}
/** Returns false when nothing was cleared or a store could not be updated. */
export async function acknowledgePayment(input) {
    const { nonce, paymentJournal, spendLedger } = input;
    let ok = acknowledgeLiveByNonce(nonce);
    if (paymentJournal !== undefined && paymentJournal !== null) {
        if (paymentJournal.list) {
            try {
                const rows = await paymentJournal.list();
                for (const row of rows) {
                    if (row.nonce !== nonce || row.answerPending !== true)
                        continue;
                    if (await ackJournalRow(paymentJournal, row.idempotencyKey, nonce))
                        ok = true;
                }
            }
            catch {
                // keep partial success
            }
        }
    }
    if (spendLedger !== undefined && spendLedger !== null) {
        try {
            if (await spendLedger.acknowledgeAnswer({ nonce }))
                ok = true;
        }
        catch {
            return ok;
        }
    }
    return ok;
}
async function pathOnJournalRow(journal, key, nonce, path) {
    let stored;
    try {
        stored = await journal.get(key);
    }
    catch {
        return false;
    }
    if (!recordIsWellFormed(stored) || stored.nonce !== nonce || stored.answerPending !== true)
        return false;
    try {
        await journal.put(key, { ...stored, answerSavedPath: path });
        return true;
    }
    catch {
        return false;
    }
}
/** Records where the answer file lives when stdio was cancelled before the response was written. */
export async function recordAnswerSavedPath(input) {
    const { nonce, path, paymentJournal, spendLedger } = input;
    if (path.trim() === "")
        return false;
    let ok = false;
    if (paymentJournal !== undefined && paymentJournal !== null && paymentJournal.list) {
        try {
            const rows = await paymentJournal.list();
            for (const row of rows) {
                if (row.nonce !== nonce || row.answerPending !== true)
                    continue;
                if (await pathOnJournalRow(paymentJournal, row.idempotencyKey, nonce, path))
                    ok = true;
            }
        }
        catch {
            /* keep partial */
        }
    }
    if (spendLedger !== undefined && spendLedger !== null && spendLedger.recordAnswerSavedPath) {
        try {
            if (await spendLedger.recordAnswerSavedPath({ nonce, path }))
                ok = true;
        }
        catch {
            return ok;
        }
    }
    return ok;
}
