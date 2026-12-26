/**
 * Clear `answerPending` after the caller received the answer (MCP stdio write finished).
 */
import { acknowledgeLiveByNonce } from "./payment-guard.js";
import type { SafePayJournal } from "./safe-pay-journal.js";
import { recordIsWellFormed } from "./safe-pay-journal.js";
import type { SpendLedger } from "./spend-ledger.js";

export type AcknowledgePaymentInput = {
  nonce: string;
  paymentJournal?: SafePayJournal | null;
  spendLedger?: SpendLedger | null;
};

async function ackJournalRow(journal: SafePayJournal, key: string, nonce: string): Promise<boolean> {
  let stored: unknown;
  try {
    stored = await journal.get(key);
  } catch {
    return false;
  }
  if (!recordIsWellFormed(stored) || stored.nonce !== nonce || stored.answerPending !== true) return false;
  const cleared = { ...stored, answerPending: false };
  try {
    await journal.put(key, cleared);
    return true;
  } catch {
    return false;
  }
}

/** Returns false when nothing was cleared or a store could not be updated. */
export async function acknowledgePayment(input: AcknowledgePaymentInput): Promise<boolean> {
  const { nonce, paymentJournal, spendLedger } = input;
  let ok = acknowledgeLiveByNonce(nonce);
  if (paymentJournal !== undefined && paymentJournal !== null) {
    if (paymentJournal.list) {
      try {
        const rows = await paymentJournal.list();
        for (const row of rows) {
          if (row.nonce !== nonce || row.answerPending !== true) continue;
          if (await ackJournalRow(paymentJournal, row.idempotencyKey, nonce)) ok = true;
        }
      } catch {
        // keep partial success
      }
    }
  }
  if (spendLedger !== undefined && spendLedger !== null) {
    try {
      if (await spendLedger.acknowledgeAnswer({ nonce })) ok = true;
    } catch {
      return ok;
    }
  }
  return ok;
}