import { type PaidContent, type ToolPaymentState } from "./paid-content.js";
import type { BalanceShortfall, SpendLedger, SpendLedgerCallStart } from "@vet402/sdk";
export declare const SAFE_PAY_BODY_PREVIEW_CHARS = 20000;
/** JSON-RPC of the payment chain, read when it is unclear whether a payment went through. */
export declare const PAYMENT_RPC_URL_ENV = "VET402_PAYMENT_RPC_URL";
export type SafePaySigner = {
    address: string;
    signTypedData: (typedData: {
        domain: Record<string, unknown>;
        types: Record<string, {
            name: string;
            type: string;
        }[]>;
        primaryType: string;
        message: Record<string, unknown>;
    }) => Promise<string>;
};
export type SafePayToolInput = {
    url: string;
    method?: "GET" | "POST";
    body?: string;
    contentType?: string;
    maxUsd?: number;
    fallback?: "same-use" | "off";
    maxAttempts?: number;
    /** Extra headers for the seller. */
    headers?: Record<string, string>;
    /** Characters of the answer put into the result. Longer answers are saved to a file. */
    maxContentChars?: number;
    /** Buy again although an earlier payment for the same request went through without an answer. */
    allowRepeatPayment?: boolean;
};
export type SafePayToolDeps = {
    env: Record<string, string | undefined>;
    /** Null when no payer is configured (no key, a malformed key, or viem missing). */
    signer: SafePaySigner | null;
    /** Loads `@vet402/sdk`. Tests pass a fake. */
    loadSdk?: () => Promise<Record<string, unknown>>;
    fetch?: typeof fetch;
    /** Where signed payments are remembered across restarts. Undefined keeps them in memory. */
    paymentJournal?: unknown;
    spendLedger?: SpendLedger;
    /** What the spend ledger held when the tool call started. */
    callStart?: SpendLedgerCallStart;
    additionalSpendReasonCodes?: string[];
    /** Set only by MCP stdio handlers in index.ts when the installed SDK supports ack. */
    holdUntilAcknowledged?: boolean;
};
export type SafePayToolOutput = {
    status: string;
    /** What happened to the money: paid, may_have_paid or not_paid. */
    payment_state: ToolPaymentState;
    /** True when the money moved and the answer arrived. */
    paid: boolean;
    final_url: string | null;
    spent_usd: number;
    max_usd: number;
    attempts: unknown[];
    alternatives: unknown[];
    delivery: unknown;
    receipt: unknown;
    refund_request: unknown;
    reason_codes: string[];
    /** The earlier payment that stopped this call, when one did. */
    previous_payment: unknown;
    response: PaidContent | null;
    summary: string;
    spend_rule?: string;
    spend_rule_cap_usd?: number;
    spend_ledger_busy_files?: string[];
    /** Set when the wallet holds less than this payment needs. Nothing was signed. */
    balance_shortfall?: BalanceShortfall;
    x402_accept?: {
        network: string;
        amount: string;
        payTo: string;
        asset: string;
    };
    approval_hold_facts?: Record<string, unknown>;
};
export declare function paymentNonceFromSdkResult(result: {
    attempts: unknown[];
    previousPayment?: unknown;
}): string | null;
export declare function runSafePayTool(input: SafePayToolInput, deps: SafePayToolDeps): Promise<SafePayToolOutput>;
