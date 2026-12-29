import type { BalanceShortfall } from "./wallet-balance.js";
import { type PayOptions, type PayStatus } from "./pay.js";
import { type PaymentState } from "./payment-guard.js";
import { type SafePayDelivery } from "./safe-pay-delivery.js";
import { type SafePayConfirmation, type SafePayJournal, type SafePayJournalRecord } from "./safe-pay-journal.js";
import { type SafePayReceipt } from "./safe-pay-receipt.js";
/** Default cap on pay() calls in one safePay call, the original URL included. */
export declare const DEFAULT_SAFE_PAY_MAX_ATTEMPTS = 3;
/** Default wall-clock limit for each vet402 read (resolve and decision) inside safePay. */
export declare const DEFAULT_SAFE_PAY_CHECK_TIMEOUT_MS = 5000;
/** Default limit on waiting for `confirmations` blocks after a payment. */
export declare const DEFAULT_SAFE_PAY_CONFIRMATION_TIMEOUT_MS = 120000;
export type SafePayOptions = Omit<PayOptions, "maxUsd"> & {
    /** "same-use" (default) tries vet402's alternatives. "off" makes one pay() call and stops. */
    fallback?: "same-use" | "off";
    /** pay() calls in this call, the original URL included. Default 3. */
    maxAttempts?: number;
    /** Total USD every payment signed in this call may add up to. Default 1. */
    maxUsd?: number;
    /**
     * Wall-clock limit for each vet402 read (resolve and decision). Default 5000 ms. Past it the call
     * returns "degraded" and nothing is signed for that URL.
     */
    checkTimeoutMs?: number;
    /**
     * What to do when vet402 cannot be read for an alternative. "stop" (default) returns "degraded".
     * "next" moves to the next alternative. Neither pays a URL vet402 did not answer for.
     */
    onDegraded?: "stop" | "next";
    /** JSONL path. Each receipt is appended as one line. Nothing is written unless this is set. */
    receiptStore?: string;
    /** Called with the refund request when a payment was signed and the answer did not arrive. */
    onUndelivered?: (request: SafePayRefundRequest) => void | Promise<void>;
    /**
     * The caller's name for this job. Calls with the same key share one payment: the signed authorization is
     * written to `paymentJournal` before the wallet signs, and a later call checks the chain before signing again.
     */
    idempotencyKey?: string;
    /** Where records are kept. Default: memory of this process. Without `idempotencyKey` the request itself is the name. */
    paymentJournal?: SafePayJournal;
    /**
     * JSON-RPC URL for the payment chain, read to resolve an unclear or earlier payment. Default: the chain's public
     * RPC. `null` reads nothing. `confirmations` above 0 needs it to be set.
     */
    rpcUrl?: string | null;
    /** Blocks to wait for on the settlement transaction before `confirmation.confirmed` is true. Default 0 (no chain read). */
    confirmations?: number;
    /** Limit on that wait. Default 120000 ms. */
    confirmationTimeoutMs?: number;
};
export type SafePayAttemptOutcome = PayStatus | "degraded" | "input_shape_changed";
export type SafePayAttempt = {
    url: string;
    role: "original" | "alternative";
    /** vet402's verdict word for this URL. Null when vet402 returned none. */
    recommendation: string | null;
    /** True when pay() returned "paid". */
    paid: boolean;
    /** True when a payment authorization was signed (money may have moved even when `paid` is false). */
    signed: boolean;
    /** EIP-3009 nonce, or the Solana memo, when this attempt signed. Null otherwise. */
    nonce: string | null;
    txHash: string | null;
    /** USD signed in this attempt. 0 when nothing was signed. */
    amountUsd: number;
    outcome: SafePayAttemptOutcome;
    reasonCodes: string[];
};
export type SafePayCandidate = {
    host: string;
    resourceUrl: string;
    network: string | null;
    deliveredCount: number;
    lastDeliveredAt: string;
    /** Null when vet402 sent none. */
    inputShapeHash: string | null;
    /**
     * Why safePay did not pay it: "input_shape_unknown" (a hash is missing on either side),
     * "input_shape_differs", "network_differs", "not_tried" (attempts or budget ran out, or the
     * call stopped first).
     */
    notPaidBecause: "input_shape_unknown" | "input_shape_differs" | "network_differs" | "not_tried";
};
export type SafePayRefundRequest = {
    /** The paid URL and the seller's payee address. */
    resource: string;
    payTo: string | null;
    network: string | null;
    amount: string | null;
    txHash: string | null;
    /** Why it counts as not delivered (the B1 reason). */
    reason: string;
    /** Plain English text the caller can send to the seller. Nothing is sent by vet402. */
    subject: string;
    text: string;
    evidence: {
        receipt: SafePayReceipt | null;
        paymentRequired: string | null;
        responseStatus: number | null;
        bodySha256: string | null;
    };
};
/**
 * "already_paid": an earlier call for the same `idempotencyKey` or the same request signed an authorization that the chain shows as used.
 * "authorization_pending": an earlier authorization may still settle, or could not be checked, so nothing was signed.
 */
export type SafePayStatus = PayStatus | "degraded" | "already_paid" | "authorization_pending";
export type SafePayResult = {
    status: SafePayStatus;
    /** The URL whose answer is in `response`. Null when no answer arrived. */
    finalUrl: string | null;
    /** The answer. When it broke off, the part that arrived, and `delivery.reason` is "incomplete_body". Null when none. */
    response: Response | null;
    attempts: SafePayAttempt[];
    /** Alternatives vet402 named that safePay did not pay. */
    alternatives: SafePayCandidate[];
    /** USD signed in this call, across every attempt. Never above `maxUsd`. */
    spentUsd: number;
    /** B1 result for the answer in `response`, or for a signed payment with no answer. Null when nothing was paid or answered. */
    delivery: SafePayDelivery | null;
    /** B2 receipt for the signed payment. Null when nothing was signed. */
    receipt: SafePayReceipt | null;
    /** B3, when a payment was signed and the answer did not arrive. */
    refundRequest: SafePayRefundRequest | null;
    /** Reason codes of the last attempt, plus safePay's own ("budget_exhausted", "max_attempts", ...). */
    reasonCodes: string[];
    /** Set when appending to `receiptStore` failed. */
    receiptStoreError: string | null;
    /**
     * What happened to the money: "paid", "may_have_paid" or "not_paid". "paid" can come with no answer, and then
     * `response` is null or an error page. When the call stopped for an earlier payment, this describes that one.
     */
    paymentState: PaymentState;
    /** The record an earlier call for the same key or request left. Null when there is none. */
    previousPayment: SafePayJournalRecord | null;
    /** The block wait for `confirmations`. Null when `confirmations` is 0 or nothing was paid. */
    confirmation: SafePayConfirmation | null;
    /** Set when spend-rules evaluation refused with a named rule. */
    spend_rule?: string;
    spend_rule_cap_usd?: number;
    spend_ledger_busy_files?: string[];
    /** Set with `payer_insufficient_balance`: what the wallet holds and what the payment needs. */
    balance_shortfall?: BalanceShortfall;
    x402_accept?: {
        network: string;
        amount: string;
        payTo: string;
        asset: string;
    };
    approval_hold_facts?: import("./spend-ledger.js").ApprovalHoldInput;
};
export declare function safePay(url: string | URL, init: RequestInit | undefined, options: SafePayOptions): Promise<SafePayResult>;
export declare class SafePayError extends Error {
    readonly result: SafePayResult;
    constructor(result: SafePayResult);
}
/**
 * Returns a function with the same call shape as fetch, the way x402's `wrapFetchWithPayment(fetch, account)`
 * does. Each call runs safePay() for that URL. It resolves with the answer when one arrived (paid or free)
 * and throws {@link SafePayError} with the full result on `.result` otherwise. `onResult` sees every result.
 */
export declare function wrapFetchWithSafePay(fetchImpl: typeof fetch, account: SafePayOptions["account"], options?: Omit<SafePayOptions, "account" | "fetch"> & {
    onResult?: (result: SafePayResult) => void;
}): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
