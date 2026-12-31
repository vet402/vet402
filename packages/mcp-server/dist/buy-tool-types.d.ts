import type { SpendLedgerSetup } from "./spend-ledger-env.js";
import type { SafePaySigner, SafePayToolDeps, SafePayToolOutput } from "./safe-pay-tool.js";
import type { ProtectChildOptions, ProtectChild, startProtectChild } from "./protect-child.js";
import type { ResourceDecisionOutcome } from "./resource-decision.js";
import type { SpendLedgerCallStart } from "@vet402/sdk";
export type BuyRefund = "preferred" | "required" | "not_needed";
export type BuyNextAction = "use_response" | "call_buy_again_same_input" | "ask_human" | "stop";
export type BuyRoute = "protect" | "direct" | "none";
export type BuyRefundState = "none" | "possible" | "returned" | "unknown";
export type BuyToolInput = {
    url: string;
    max_usd: number;
    method?: "GET" | "POST";
    body?: string;
    content_type?: string;
    headers?: Record<string, string>;
    refund?: BuyRefund;
    buy_again?: string;
    max_content_chars?: number;
};
export type BuyToolOutput = {
    summary: string;
    payment_state: import("./paid-content.js").ToolPaymentState;
    route: BuyRoute;
    refund_state: BuyRefundState;
    spent_usd: number;
    response: SafePayToolOutput["response"];
    payment_info_hash: string | null;
    reason_codes: string[];
    next_action: BuyNextAction;
};
export type BuyToolDeps = {
    env: Record<string, string | undefined>;
    /** Left out: the wallet of `env` is read for every decision. */
    signer?: SafePaySigner | null;
    fetch?: typeof fetch;
    spendSetup?: SpendLedgerSetup;
    protect?: Omit<ProtectChildOptions, "env">;
    startProtect?: typeof startProtectChild;
    /** What `safe_pay` of this server gets too, so that its answer counts as delivered only when the caller has it. */
    safePay?: Pick<SafePayToolDeps, "paymentJournal" | "holdUntilAcknowledged" | "additionalSpendReasonCodes">;
    /** Gets the answer of a payment on the direct way. */
    onDirect?: (out: SafePayToolOutput) => void;
    runSafePay?: typeof import("./safe-pay-tool.js").runSafePayTool;
    vet402Outcome?: ResourceDecisionOutcome;
    protectCallTimeoutMs?: number;
};
export type BuyCallTiming = {
    callStart?: SpendLedgerCallStart;
    startedMs: number;
};
export type { ProtectChild };
