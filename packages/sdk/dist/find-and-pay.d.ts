import { type BalanceShortfall } from "./wallet-balance.js";
import { type SpendLedger, type SpendLedgerCallStart } from "./spend-ledger.js";
import { type SafePayOptions } from "./safe-pay.js";
import { type PaymentRpcUrls, type PaymentState } from "./payment-guard.js";
import type { SafePayJournalRecord } from "./safe-pay-journal.js";
import type { SafePayReceipt } from "./safe-pay-receipt.js";
/** How many find rows one call may try. The server returns at most three. Two leaves one retry. */
export declare const DEFAULT_FIND_AND_PAY_MAX_CANDIDATES = 2;
export type FindAndPaySource = {
    q: string;
    url?: undefined;
} | {
    url: string | URL;
    q?: undefined;
};
export type FindAndPayOptions = {
    /** EIP-3009 signer. vet402 never holds it. Same account `safePay` takes. */
    account: SafePayOptions["account"];
    /**
     * Total USD every payment signed in this call may add up to. Default {@link DEFAULT_MAX_PER_TX_USD} (1).
     * Once the signed total reaches it, later rows are not called.
     */
    maxUsd?: number;
    /** Find rows this call may try, after duplicates are dropped. Default 2. An integer from 1 through 10. */
    maxCandidates?: number;
    network?: SafePayOptions["network"];
    allowWarn?: boolean;
    allowUnknown?: boolean;
    apiKey?: string;
    apiUrl?: string;
    fetch?: typeof fetch;
    decisionStore?: string;
    requestTimeoutMs?: number;
    paidResponseTimeoutMs?: number;
    /** Wall-clock limit for the find read and for each vet402 read inside `safePay`. Default 5000 ms. */
    checkTimeoutMs?: number;
    receiptStore?: string;
    onUndelivered?: SafePayOptions["onUndelivered"];
    /**
     * Remembers a URL and request that were already signed. The default is one memory record for
     * this process. Pass {@link createFindAndPaySignatureStore} to start a fresh job.
     */
    signatureStore?: FindAndPaySignatureStore;
    /** JSON-RPC URL read when a signed payment's result is unclear. Default: the chain's public RPC. `null` reads nothing. */
    rpcUrl?: string | null;
    /** JSON-RPC URL per chain, for earlier payments of the same request on another chain. Default: their public RPC. Not read when `rpcUrl` is null. */
    rpcUrls?: PaymentRpcUrls;
    /** How long the chain is read again for a payment whose answer was lost. Default 4000 ms. */
    chainCheckMs?: number;
    /** Limits on the body of the paid answer. Defaults 100 MiB and 120000 ms. */
    maxResponseBytes?: number;
    responseBodyTimeoutMs?: number;
    spendLedger?: SpendLedger;
    /** From `spendLedgerCallStart(spendLedger)`, for a caller that does other work first. Default: taken when this function starts. */
    callStart?: SpendLedgerCallStart;
    /**
     * Reads the USDC balance of the wallet right before it is asked to sign. When it is below the price, or below the price
     * plus what earlier payments on `spendLedger` can still take, nothing is signed and nothing is reserved: the reason code
     * is `payer_insufficient_balance`, and `balance_shortfall` has the figures. The same call can be made again right after
     * USDC was added. A balance that cannot be read in 3 seconds does not stop the payment, and `balance_unchecked` is among
     * the reason codes. Default false.
     */
    checkBalance?: boolean;
};
/**
 * Why a remembered signature must not be signed again.
 * `paid` is not kept in the store: the answer arrived in full, so the same job later is a new purchase.
 * `expired_unused`: the chain showed that the payment can never settle, so this record no longer holds the call.
 * `declined` is no longer written. An older record with that outcome holds the call, same as `unknown`.
 */
export type FindAndPaySignatureOutcome = "declined" | "unknown" | "unexpected" | "paid" | "expired_unused";
/** One signature `findAndPay` has already made for a URL and request. */
export type FindAndPaySignedRecord = {
    url: string;
    nonce: string | null;
    txHash: string | null;
    outcome: FindAndPaySignatureOutcome;
    responseStatus: number | null;
    contentType: string | null;
    deliveryReason: string | null;
    paymentState?: PaymentState;
    /** What was signed, without the signature. The next call reads the chain with it. A record without it holds the job. */
    authorization?: SafePayJournalRecord;
};
/**
 * A record the caller can keep. `get` returns undefined when this URL and request have not been signed. A payment that
 * stopped the walk is kept under a second key, made from the source and the request. The next call with the same source
 * then stops there, also when vet402's list cannot be read or has changed.
 */
export type FindAndPaySignatureStore = {
    get(key: string): FindAndPaySignedRecord | undefined;
    put(key: string, record: FindAndPaySignedRecord): void;
};
export declare function createFindAndPaySignatureStore(): FindAndPaySignatureStore;
/** A candidate that was paid and whose answer did not arrive. */
export type FindAndPayUndelivered = {
    url: string;
    /** Transaction the seller named. Null when the seller named none. */
    txHash: string | null;
    /** The seller's answer. Null when none arrived (a timeout after the signature, for example). */
    response: Response | null;
    receipt: SafePayReceipt | null;
    amountUsd: number;
    /** Why it did not count as delivered (`empty_body`, `status_not_2xx`, `no_response`, ...). */
    reason: string;
};
export type FindAndPayStatus = "paid" | "no_payment_required" | "failed" | "refused" | "paid_outcome_unknown" | "paid_delivered_unexpected";
/** Nonce, transaction and response facts for a signed row whose outcome stopped the walk. */
export type FindAndPayEvidence = {
    url: string;
    nonce: string | null;
    txHash: string | null;
    response: {
        status: number | null;
        contentType: string | null;
        deliveryReason: string;
    };
};
export type FindAndPayResult = {
    /**
     * "paid": a row was signed, the seller confirmed settlement, and the answer arrived. No later row is tried.
     * "no_payment_required": a row answered with a body and did not ask for payment.
     * "failed": a body arrived after a signature without a confirmed settlement. The authorization may still settle. No later row is tried.
     * "refused": nothing was signed and no answer arrived.
     * "paid_outcome_unknown": a payment was signed and the answer did not arrive. That includes a timeout, a dropped response, an unreadable body, and a 402 that names no transaction. No later row is tried.
     * "paid_delivered_unexpected": a payment was signed and a response arrived that is not the declared answer, or a settlement transaction exists without that answer. No later row is tried.
     */
    status: FindAndPayStatus;
    /** The URL whose answer is in `response`. Null when none arrived. */
    finalUrl: string | null;
    response: Response | null;
    /** Receipt for the answer in `response`, when that answer was paid. Null otherwise. */
    receipt: SafePayReceipt | null;
    /** Paid rows whose answer did not arrive, in the order they were tried. */
    undelivered: FindAndPayUndelivered[];
    /** USD signed in this call. Never above `maxUsd`. */
    spentUsd: number;
    reasonCodes: string[];
    /** Set when a signature stopped the walk, from this call or an earlier one. Null when nothing stopped it. */
    evidence: FindAndPayEvidence | null;
    /** What happened to the money: "paid", "may_have_paid" or "not_paid". An earlier payment that stopped the walk counts. */
    paymentState: PaymentState;
    /** Set with `payer_insufficient_balance`: what the wallet holds and what the payment needs. No other row was tried. */
    balance_shortfall?: BalanceShortfall;
};
/** https URL with the fragment removed, so a second copy of the same row is not paid. */
export declare function candidateKey(raw: string): string | null;
export declare function readSource(source: FindAndPaySource): {
    kind: "q";
    value: string;
} | {
    kind: "url";
    value: string;
};
export declare function findAndPay(source: FindAndPaySource, init: RequestInit | undefined, options: FindAndPayOptions): Promise<FindAndPayResult>;
