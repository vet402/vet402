/**
 * pay(url, init, { account }): check an x402 seller with vet402, then pay it.
 *
 * This file adds no second judgment. Every decision to sign stays in payOrRefuse. pay() only reads
 * the seller's unpaid 402 so the caller does not have to supply payTo and price, then hands those
 * values to payOrRefuse, which reads the 402 again and refuses when they no longer match.
 *
 * Transport: vet402 reads stop on {@link PayOptions.requestTimeoutMs} and caller abort. Unpaid seller
 * probes wait only for headers within that limit and close the connection when headers time out.
 * After payment is sent, the call waits for headers up to {@link PayOptions.paidResponseTimeoutMs}
 * or caller abort. That wait owns an AbortController on the payment request, so a timeout or a
 * caller abort cuts the request. The call then returns failed with signed and nonce if headers
 * never arrived. Once headers have arrived, that wait no longer cuts the body.
 *
 * Default: only ALLOW pays. WARN needs allowWarn. A URL vet402 has no record of needs allowUnknown.
 */
import { type ChainProfileName } from "./chain-profile.js";
import type { BalanceShortfall } from "./wallet-balance.js";
import { type PayOrRefuseBaseInput, type PayReceipt, type PayerAccount } from "./pay-or-refuse.js";
import { type SpendLedger, type SpendLedgerCallStart } from "./spend-ledger.js";
import { type CrossChain, type PaymentRpcUrls, type PaymentState } from "./payment-guard.js";
import type { SafePayJournal, SafePayJournalRecord } from "./safe-pay-journal.js";
/** Appended to `summary` on {@link PayResult} when vet402 answered `network_unmatched` (reason codes stay unchanged). */
export declare const PAY_NETWORK_UNMATCHED_SUMMARY = "vet402 has a listing for this URL on another network, and none on the one you are paying on.";
/** Default wall-clock limit for paid seller response headers after a payment is sent. */
export declare const DEFAULT_PAID_RESPONSE_TIMEOUT_MS = 120000;
export type PayOptions = {
    /** EIP-3009 signer. vet402 never holds it. */
    account: PayerAccount;
    /** Largest price this call may pay, in USD. Default 1. */
    maxUsd?: number;
    /** Chain to pay on. Default "base". */
    network?: ChainProfileName;
    /** Pay a WARN seller when vet402 has recorded at least one delivery from it. Default false. */
    allowWarn?: boolean;
    /** Pay a URL vet402 has no record of when the payee score passes. Default false. */
    allowUnknown?: boolean;
    apiKey?: string;
    apiUrl?: string;
    /** Default: the global fetch. */
    fetch?: typeof fetch;
    /** JSONL path for decision rows. Nothing is written unless this is set. */
    decisionStore?: string;
    /** Wall-clock limit for vet402 reads and unpaid seller probes. Default {@link DEFAULT_REQUEST_TIMEOUT_MS}. */
    requestTimeoutMs?: number;
    /**
     * Wall-clock limit for waiting on paid seller response headers after payment is sent.
     * Default {@link DEFAULT_PAID_RESPONSE_TIMEOUT_MS}. Does not cut off the request once headers arrive.
     */
    paidResponseTimeoutMs?: number;
    /**
     * Limits on the body of the paid answer: its size (default 100 MiB) and the time from the headers to its end
     * (default 120000 ms). Past either one the part that arrived is returned with `answer_incomplete`, and the same
     * request is not paid again. Raise them for large files and long streams.
     */
    maxResponseBytes?: number;
    responseBodyTimeoutMs?: number;
    /**
     * JSON-RPC URL read after a signed payment whose result is unclear, and before the same request is signed again.
     * Default: the chain's public RPC (`https://mainnet.base.org` on Base). `null` reads nothing, and then an unclear
     * payment stays `may_have_paid`.
     */
    rpcUrl?: string | null;
    /** JSON-RPC URL per chain, for earlier payments of the same request on another chain. Default: their public RPC. Not read when `rpcUrl` is null. */
    rpcUrls?: PaymentRpcUrls;
    /** How long the chain is read again for a payment whose answer was lost. Default 4000 ms. 0 reads once. */
    chainCheckMs?: number;
    /** Your name for this purchase. Calls with the same key share one payment. Default: wallet, chain, method, URL and body. */
    idempotencyKey?: string;
    /**
     * Where the record of a signed payment is kept. It is written before the wallet signs and read before the next
     * signature, so a retry from another process does not pay again. Default: memory of this process, for 24 hours.
     */
    paymentJournal?: SafePayJournal;
    /**
     * Buy again although an earlier payment for the same request went through without a complete answer. Default false.
     * It never signs while the earlier payment can still settle. A seller whose right answer is an empty body needs it
     * for every purchase after the first.
     */
    allowRepeatPayment?: boolean;
    holdUntilAcknowledged?: boolean;
    /** Used by safePay to name the journal it writes itself. */
    journalScope?: object;
    /** Passed down by the paying functions of this package: what the outer call holds and has seen of the request on other chains. */
    crossChain?: CrossChain;
    /** Optional shared spend ledger (see `createFileSpendLedger`). */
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
    /** Linked job keys for cross-URL pending checks (sha256 hex). */
    jobKeys?: string[];
    quotedAccept?: PayOrRefuseBaseInput["quotedAccept"];
    findBuy?: PayOrRefuseBaseInput["findBuy"];
};
export type PayStatus = "paid" | "refused" | "failed" | "no_payment_required";
export type PayResult = {
    /**
     * "paid": the seller confirmed settlement with a transaction id and a 2xx answer other than 202. "refused": nothing was signed.
     * "failed": a payment may exist, so read `paymentState` before trying again. This includes an answer that broke off
     * (`answer_incomplete`, with the part that arrived in `response`), and a seller that said
     * success but named no transaction, or answered 202 or a non-2xx status (reason code `settle_unconfirmed`).
     * "no_payment_required": the seller answered without asking for payment.
     */
    status: PayStatus;
    /** The seller's answer, already received, so reading it cannot fail. Null when no answer is available. */
    response: Response | null;
    /** vet402's verdict for this URL. Null when vet402 returned none. */
    recommendation: string | null;
    reasonCodes: string[];
    /** True when a payment authorization was signed. */
    signed: boolean;
    txHash: string | null;
    receipt: PayReceipt | null;
    /**
     * What happened to the money. "paid": it moved. "may_have_paid": a signed payment exists and may have settled or
     * may still settle. "not_paid": nothing was signed, or it expired unused. When the call stopped because of an
     * earlier payment for the same request, this describes that earlier payment.
     */
    paymentState: PaymentState;
    /** The earlier payment that stopped this call. Null otherwise. */
    previousPayment: SafePayJournalRecord | null;
    /** Set when spend-rules evaluation refused with a named rule. */
    spend_rule?: string;
    spend_rule_cap_usd?: number;
    spend_ledger_busy_files?: string[];
    /** Set with `payer_insufficient_balance`: what the wallet holds and what the payment needs. */
    balance_shortfall?: BalanceShortfall;
    /** Pinned 402 accept when the seller was read before a refusal. */
    x402_accept?: {
        network: string;
        amount: string;
        payTo: string;
        asset: string;
    };
    approval_hold_facts?: import("./spend-ledger.js").ApprovalHoldInput;
    /** Extra English context when vet402 had no listing on the paying network. */
    summary?: string;
};
export declare function pay(url: string | URL, init: RequestInit | undefined, options: PayOptions): Promise<PayResult>;
