/**
 * Before a tool answer says "not_paid", read what is known about an earlier payment for the same request.
 * Never signs and never throws to callers.
 */
import type { EarlierPaymentReport, SafePayJournal } from "@vet402/sdk";
import { type ToolPaymentState } from "./paid-content.js";
export type EarlierPaymentLookup = {
    url: string;
    method?: string;
    body?: string | null;
    /** Null looks up by URL only across payers. */
    payer: string | null;
    paymentJournal?: SafePayJournal;
    rpcUrl?: string;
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
