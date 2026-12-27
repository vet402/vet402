/**
 * Before a tool answer says "not_paid", read what is known about an earlier payment for the same request.
 * Never signs and never throws to callers.
 */
import type { EarlierPaymentReport, SafePayJournal, SpendLedger } from "@vet402/sdk";
import { type ToolPaymentState } from "./paid-content.js";
export type EarlierPaymentLookup = {
    /** Undefined for a find-and-pay job named by a search. Its payment is found by `job`. */
    url: string | undefined;
    /** What was asked for, as the summary names it. Default: `url`. */
    label?: string;
    method?: string;
    body?: string | null;
    /** Null looks up by URL only across payers. */
    payer: string | null;
    /** The find-and-pay job. Its payment has a key of its own on the spend ledger. */
    job?: {
        q: string;
    } | {
        url: string;
    };
    paymentJournal?: SafePayJournal;
    spendLedger?: SpendLedger;
    /** The call asks for another payment for the same request. */
    allowRepeatPayment?: boolean;
    rpcUrl?: string;
    svmRpcUrl?: string;
    fetch?: typeof fetch;
};
/** Maps {@link EarlierPaymentReport} to tool fields. Shared by cap exits and refusal upgrades. */
export declare function paymentStateFromEarlierReport(earlier: EarlierPaymentReport, url: string): {
    payment_state: ToolPaymentState;
    summary: string;
};
/** Use when no earlier-payment lookup ran (for example session cap with no resource URL). */
export declare function paymentStateWhenNoEarlierLookup(): ToolPaymentState;
type RefusalWithState = {
    payment_state: ToolPaymentState;
    signed?: boolean;
    summary: string;
    reason_codes?: string[];
    refuse_reasons?: string[];
    previous_payment?: unknown;
};
/** The only exit that turns a fresh "not_paid" refusal into paid / may_have_paid when records say so. */
export declare function applyEarlierPayment<T extends RefusalWithState>(result: T, lookup: EarlierPaymentLookup | null): Promise<T>;
export declare function earlierPaymentState(lookup: EarlierPaymentLookup): Promise<{
    payment_state: ToolPaymentState;
    summary: string;
}>;
export {};
