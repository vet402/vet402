import { type RpcCaller, type SafePayJournalRecord } from "../safe-pay-journal.js";
import { type SafePayReceipt } from "../safe-pay-receipt.js";
import type { PurchaseParts } from "./sheet.js";
export type GatherNote = "offer_time_from_journal"
/** No RPC was passed in, or the receipt names no transaction. */
 | "payment_not_looked_up"
/** The chain has no successful transaction of this payment under that id. */
 | "payment_not_found"
/** The chain could not be read, so nothing is known about the payment. */
 | "payment_not_read" | "refund_not_read"
/** A transfer back names no purchase. It was matched by token, shop and payer only. */
 | "refund_matched_by_address" | "more_than_one_transfer_back";
export type GatherResult = {
    ok: true;
    parts: PurchaseParts;
    notes: GatherNote[];
} | {
    ok: false;
    problems: string[];
};
export type GatherInput = {
    receipt: SafePayReceipt;
    /** The journal record of the same payment. It has the nonce and the time before signing. */
    journal: SafePayJournalRecord;
    lookForRefund: boolean;
};
export type GatherDeps = {
    /** JSON-RPC of the chain of the payment. It is only read. */
    rpc: RpcCaller | null;
    nowMs: () => number;
    /** Pass one that reads the chain when the payer is a contract wallet. */
    verifyReceipt?: (receipt: SafePayReceipt) => Promise<{
        valid: boolean;
    }>;
};
/**
 * Reads what `purchaseSheet` needs for one payment of `safePay`: the buyer's signed receipt, the journal record and the chain.
 * It signs nothing and changes nothing. "Not there" and "could not be read" are never the same answer.
 * The human approval and the delivery proof are left null.
 */
export declare function gatherPurchase(input: GatherInput, deps: GatherDeps): Promise<GatherResult>;
