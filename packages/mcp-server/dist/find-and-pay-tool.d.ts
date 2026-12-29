import { type PaidContent, type ToolPaymentState } from "./paid-content.js";
import { type SafePaySigner } from "./safe-pay-tool.js";
import { type SpendLedgerSetup } from "./spend-ledger-env.js";
import type { BalanceShortfall, SpendLedgerCallStart } from "@vet402/sdk";
export type FindAndPayMode = "quote" | "buy";
/** Used by the tool and by the server handler. A call without `mode` never signs. */
export declare const DEFAULT_FIND_AND_PAY_MODE: FindAndPayMode;
export type FindAndPayToolInput = {
    q?: string;
    url?: string;
    mode?: FindAndPayMode;
    quoteId?: string;
    maxUsd?: number;
    maxContentChars?: number;
};
export type FindAndPayToolDeps = {
    env: Record<string, string | undefined>;
    signer: SafePaySigner | null;
    spendSetup: SpendLedgerSetup;
    /** What the spend ledger held when the tool call started. */
    callStart?: SpendLedgerCallStart;
    loadSdk?: () => Promise<Record<string, unknown>>;
    fetch?: typeof fetch;
    additionalSpendReasonCodes?: string[];
    /** Set only by MCP stdio handlers in index.ts when the installed SDK supports ack. */
    holdUntilAcknowledged?: boolean;
};
export type FindAndPayNextAction = "use_response" | "call_find_and_pay_buy_with_quote_id" | "rephrase_job_or_paste_url" | "get_a_new_quote" | "use_safe_pay" | "stop_or_ask_human";
export type FindAndPayToolOutput = {
    mode_effective: FindAndPayMode;
    summary: string;
    payment_state: ToolPaymentState;
    reason_codes: string[];
    next_action: FindAndPayNextAction;
    max_usd: number;
    quote_id?: string;
    quote_bound?: boolean;
    job_fingerprint?: string;
    selected?: Record<string, unknown> | null;
    alternatives?: Record<string, unknown>[];
    expires_at?: string;
    protect_refund?: string;
    status?: string;
    final_url?: string | null;
    spent_usd?: number;
    response?: PaidContent | null;
    attempts?: unknown[];
    evidence?: unknown;
    undelivered?: unknown[];
    /** The earlier payment that stopped this buy, when one did. */
    previous_payment?: unknown;
    spend_rule?: string;
    spend_rule_cap_usd?: number;
    spend_ledger_busy_files?: string[];
    /** Set when the wallet holds less than this payment needs. Nothing was signed. */
    balance_shortfall?: BalanceShortfall;
    x402_accept?: Record<string, unknown>;
    approval_hold_facts?: Record<string, unknown>;
    left_out?: Record<string, number>;
};
export declare function runFindAndPayTool(input: FindAndPayToolInput, deps: FindAndPayToolDeps): Promise<FindAndPayToolOutput>;
export declare const FIND_AND_PAY_BODY_PREVIEW_CHARS = 20000;
