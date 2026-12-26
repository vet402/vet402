import type { SafePayJournal } from "./safe-pay-journal.js";
import type { SpendLedger } from "./spend-ledger.js";
export type AcknowledgePaymentInput = {
    nonce: string;
    paymentJournal?: SafePayJournal | null;
    spendLedger?: SpendLedger | null;
};
/** Returns false when nothing was cleared or a store could not be updated. */
export declare function acknowledgePayment(input: AcknowledgePaymentInput): Promise<boolean>;
