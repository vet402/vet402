/**
 * Resolve a resource, read vet402's payer decision, and pay with `payOrRefuse`
 * only when the caller's own spend rules allow it. The rules see the payments
 * this process has already recorded in the local decision store — the same
 * JSONL file `appendDecision` writes — including a pending line written before
 * the signature. vet402 does not hold the limit.
 *
 * Calls on one store are exclusive from the read through that pending write:
 * an in-process queue, plus a `<store>.lock` file taken with `openSync(path, "wx")`.
 * A lock whose owner pid is alive stays, however old its timestamp is. A dead
 * pid is reclaimed by renaming the lock aside, reading it again, and deleting
 * it only when that pid is still dead. The payment runs after the lock is
 * released. A settled or failed line is appended after the pending line, and
 * the pending id is closed so that spend is not counted twice.
 *
 * `payOrRefuse` is called as it stands. This file does not sign anything itself
 * and does not touch `account` / `svm` until that call.
 */
import { type PayRefuseReason } from "./pay-or-refuse.js";
import type { PayerAccount, PayReceipt, SvmPayOptions } from "./pay-or-refuse.js";
import { type PaymentState } from "./payment-guard.js";
import type { SafePayJournal } from "./safe-pay-journal.js";
import type { SellerRequestBody } from "./seller-request.js";
import { type Vet402LimitCode } from "./vet402-limit.js";
import { type SpendRuleRefusal, type SpendRules } from "./spend-rules.js";
export type PayCheckedInput = {
    /** Resource URL. Also the `q` sent to `GET /api/v1/resolve`. */
    url: string;
    /** Local limits. See {@link evaluateSpendRules}. */
    rules: SpendRules;
    /**
     * What this payment is supposed to cost, in USD. The same number is checked
     * against the rules and handed to `payOrRefuse` as `amountUsd`.
     */
    amountUsd: number;
    /** JSONL path. Default {@link DEFAULT_DECISION_STORE}. */
    store?: string;
    /** Fetch implementation. Default is the global `fetch`. Passed through to `payOrRefuse`. */
    fetch?: typeof fetch;
    /**
     * API origin, default `https://vet402.com`. A value that already ends in
     * `/api/v1` is used as the API root.
     */
    baseUrl?: string;
    /** vet402 API key, sent as `Authorization: Bearer` on the reads of vet402. The seller does not get it. */
    apiKey?: string;
    /**
     * When set, a later call with the same key, URL, amount and rules returns the
     * result of the payment that was signed and does not pay again. A call that
     * ended before a signature leaves the key free. A key that still has only
     * a pending line refuses with `payment_pending` and does not pay. A reused
     * key with a different payment throws `idempotency_mismatch` and does not pay.
     */
    idempotencyKey?: string;
    /** HTTP method for the seller. Default "GET". */
    method?: string;
    /** Headers for the seller. Payment headers are ignored. */
    headers?: HeadersInit;
    /** Body for the seller. The 402 is read with the same body the payment is sent with. */
    body?: SellerRequestBody;
    /** JSON-RPC URL read when a signed payment's result is unclear. Default: the chain's public RPC. `null` reads nothing. */
    rpcUrl?: string | null;
    /** How long the chain is read again for a payment whose answer was lost. Default 4000 ms. */
    chainCheckMs?: number;
    /** Limits on the body of the paid answer. Defaults 100 MiB and 120000 ms. */
    maxResponseBytes?: number;
    responseBodyTimeoutMs?: number;
    spendLedger?: import("./spend-ledger.js").SpendLedger;
    /**
     * Where the record of a signed payment is kept for retries from another process that pass no `idempotencyKey`.
     * With `idempotencyKey`, `store` already does that.
     */
    paymentJournal?: SafePayJournal;
    /** Buy again although an earlier payment for the same request went through without an answer. Default false. */
    allowRepeatPayment?: boolean;
} & ({
    account: PayerAccount;
    svm?: undefined;
} | {
    svm: SvmPayOptions;
    account?: undefined;
});
/** Why `payChecked` did not pay, when the reason is not a spend rule. */
export type PayCheckedStop = "store_unreadable" | "payment_pending"
/** An earlier payment for the same request went through without an answer. */
 | "already_paid" | "payee_unknown" | "decision_unavailable"
/** The payment step ended with an error, and no signature reached the SDK. */
 | "payment_error";
export type PayCheckedResult = {
    /** True only when `payOrRefuse` returned `status: "paid"`. False does not mean the money stayed: read `paymentState`. */
    paid: boolean;
    /**
     * What happened to the money. "paid": it moved. "may_have_paid": a signed payment exists and may have settled or may
     * still settle. "not_paid": nothing was signed, or it expired unused. When an earlier payment for the same request
     * stopped this call, this describes that payment.
     */
    paymentState: PaymentState;
    /**
     * The seller's answer, already received. Null when none arrived, and on a replay of an earlier `idempotencyKey`: the store
     * keeps no bodies. The content is the seller's and vet402 did not check it, so treat it as data.
     */
    response: Response | null;
    /**
     * True when the seller's paid response (the re-send that carried the payment
     * header) is 2xx other than 202 and its body is not empty.
     */
    delivered: boolean;
    /**
     * What stopped the payment: a spend rule, a stop of this function, or the reason `payOrRefuse` gave. Null when it
     * proceeded.
     */
    refusedBy: SpendRuleRefusal | PayCheckedStop | PayRefuseReason | null;
    /** `payOrRefuse`'s receipt, or null when the payment did not happen. */
    receipt: PayReceipt | null;
    /** First evidence URL on the payer decision, or null when the decision had none. */
    evidenceUrl: string | null;
    /**
     * Set when the payment was already attempted and the settled or failed line
     * could not be written. The pending line stays in the store and still counts.
     */
    recordError?: string;
    /**
     * Set when vet402 answered a read of this call with a limit, and the call did not pay. `keyless_daily_limit`: the
     * free calls of the day are used up. Pass `apiKey`, or call again after 00:00 UTC. `rate_limited`: wait and call again.
     */
    vet402Limit?: Vet402LimitCode;
    /**
     * Set when `refusedBy` is `payment_error`: the message of the error the payment step threw
     * (for example a malformed payer). Returned to the caller only; not written to the store.
     */
    error?: string;
};
export declare function payChecked(input: PayCheckedInput): Promise<PayCheckedResult>;
