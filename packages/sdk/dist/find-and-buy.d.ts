import type { BalanceShortfall } from "./wallet-balance.js";
import { type FindBuySource } from "./find-buy-job.js";
import type { SafePayAttempt, SafePayCandidate, SafePayRefundRequest, SafePayResult } from "./safe-pay.js";
import { createFindBuyQuoteStore, type FindBuyQuoteStore } from "./file-find-buy-quote-store.js";
import { type SpendLedger, type SpendLedgerCallStart } from "./spend-ledger.js";
import type { SessionSpendReserve } from "./session-spend-reserve.js";
import { type SafePayOptions } from "./safe-pay.js";
import { type PaymentRpcUrls } from "./payment-guard.js";
import { type FindLeftOut } from "./find-buy-candidates.js";
export type FindAndBuyQuoteOptions = {
    account: SafePayOptions["account"];
    spendDir: string;
    maxUsd?: number;
    maxPerTxCeilingUsd?: number;
    maxCandidates?: number;
    apiUrl?: string;
    fetch?: typeof fetch;
    checkTimeoutMs?: number;
    apiKey?: string;
    allowWarn?: boolean;
    allowUnknown?: boolean;
};
export type FindAndBuyEvidence = {
    url: string;
    nonce: string | null;
    txHash: string | null;
    response: {
        status: number | null;
        contentType: string | null;
        deliveryReason: string;
    };
};
export type FindAndBuyUndelivered = {
    url: string;
    amount_usd: number;
    reason: string;
};
export type FindAndBuyQuoteSelected = {
    url: string;
    host: string;
    amountUsd: number;
    amountMicros: string;
    payTo: string;
    network: string;
    asset: string;
};
export type FindAndBuyQuoteResult = {
    quoteId: string;
    jobFingerprint: string;
    selected: FindAndBuyQuoteSelected | null;
    alternatives: {
        url: string;
        host: string;
        quoteStatus: string;
    }[];
    expiresAt: string;
    protectRefund: "unknown" | "available" | "none";
    reasonCodes: string[];
    leftOut?: FindLeftOut;
};
export type FindAndBuyOptions = {
    account: SafePayOptions["account"];
    spendDir: string;
    spendLedger: SpendLedger;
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
    quoteId?: string;
    maxUsd?: number;
    maxPerTxCeilingUsd?: number;
    sessionSpend?: SessionSpendReserve;
    apiUrl?: string;
    fetch?: typeof fetch;
    checkTimeoutMs?: number;
    apiKey?: string;
    allowWarn?: boolean;
    rpcUrl?: string | null;
    /** JSON-RPC URL per chain, for earlier payments of the same request on another chain. Default: their public RPC. Not read when `rpcUrl` is null. */
    rpcUrls?: PaymentRpcUrls;
    /** When true, delivery keeps the job held until {@link acknowledgePayment} (callers like MCP pass this explicitly). */
    holdUntilAcknowledged?: boolean;
};
export type FindAndBuyResult = {
    status: string;
    finalUrl: string | null;
    spentUsd: number;
    reasonCodes: string[];
    paymentState: "not_paid" | "may_have_paid" | "paid";
    quoteBound: boolean;
    response: Response | null;
    attempts: SafePayAttempt[];
    alternatives?: SafePayCandidate[];
    delivery?: SafePayResult["delivery"];
    receipt?: SafePayResult["receipt"];
    refundRequest?: SafePayRefundRequest | null;
    evidence?: FindAndBuyEvidence | null;
    undelivered?: FindAndBuyUndelivered[];
    spend_rule?: string;
    spend_rule_cap_usd?: number;
    spend_ledger_busy_files?: string[];
    /** Set with `payer_insufficient_balance`: what the wallet holds and what the payment needs. */
    balance_shortfall?: BalanceShortfall;
    x402_accept?: SafePayResult["x402_accept"];
    approval_hold_facts?: SafePayResult["approval_hold_facts"];
    protectRefund?: FindAndBuyQuoteResult["protectRefund"];
    leftOut?: FindLeftOut;
    /** The payment that stopped this call. Set when `reasonCodes` names an earlier payment and its record is known. */
    previousPayment?: SafePayResult["previousPayment"];
};
export declare function signingStartedButPayUnconfirmed(paymentSigningStarted: boolean, result: SafePayResult, signedAfterPay: boolean): boolean;
/** Maps one safePay result to a find-and-buy buy outcome and releases session budget when safe. */
export declare function resolveFindBuyPayFinish(input: {
    result: SafePayResult;
    signedAfterPay: boolean;
    paymentSigningStarted: boolean;
    quoteBound: boolean;
    releaseSession: (spentMicros?: bigint) => void;
    /** When false, session budget stays reserved (e.g. before trying the next find candidate). */
    releaseSessionBudget?: boolean;
    /** Seller URL used for evidence when `result.finalUrl` is empty. */
    sellerUrl?: string;
}): FindAndBuyResult;
type FindBuyPayErrorKind = "find" | "seller" | "ledger";
export declare function findBuyPayError(kind: FindBuyPayErrorKind, cause: unknown): Error;
/** Fetch to the seller failed or timed out. Other errors (e.g. TypeError) are not seller communication. */
export declare function isSellerPayCommunicationFailure(error: unknown): boolean;
/** Next seller is tried only when nothing was signed and money is still not_paid. */
export declare function shouldTryNextFindBuyCandidate(result: SafePayResult, quoteBound: boolean, ledgerReservationRemains?: boolean, paymentSigningStarted?: boolean): boolean;
export declare function classifyFindBuyPayException(error: unknown, signingStarted: boolean): string[];
export declare function quoteFindAndBuy(source: FindBuySource, options: FindAndBuyQuoteOptions): Promise<FindAndBuyQuoteResult>;
export declare function buyFindAndBuy(source: FindBuySource, options: FindAndBuyOptions): Promise<FindAndBuyResult>;
export { createFindBuyQuoteStore, type FindBuyQuoteStore };
export type { FindLeftOut } from "./find-buy-candidates.js";
export { createSessionSpendReserve, type SessionSpendReserve } from "./session-spend-reserve.js";
export { maxUsdForMicrosCap, resolveMaxPerTxUsd } from "./find-buy-ceiling.js";
export type { FindBuySource } from "./find-buy-job.js";
