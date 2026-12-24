import { type ApprovalHoldInput, type SpendLedger } from "@vet402/sdk";
import type { SpendLedgerSetup } from "./spend-ledger-env.js";
export declare const APPROVAL_LINK_ENV = "VET402_APPROVAL_LINK";
export declare const APPROVAL_MCP_URL_ENV = "VET402_APPROVAL_MCP_URL";
export declare const DEFAULT_APPROVAL_MCP_URL = "https://vet402.com/mcp";
export declare const APPROVAL_REQUEST_TIMEOUT_MS = 8000;
export type ApprovalErrorCode = "unreachable" | "rate_limited" | "not_eligible" | "seller_refused" | "hold_unwritable" | "approval_pending";
export type ApprovalPayload = {
    url: string;
    id: string;
    expires_at: string;
    retrieval_token: string | null;
};
export type X402AcceptSummary = {
    network: string;
    amount: string;
    payTo: string;
    asset: string;
};
export type OfferApprovalInput = {
    env: Record<string, string | undefined>;
    setup: SpendLedgerSetup;
    ledger: SpendLedger | undefined;
    nowMs: number;
    url: string;
    method: string;
    resourceId: string;
    payer: string;
    body?: string;
    hasCustomHeaders: boolean;
    solanaPayee: boolean;
    refuseReasons: string[];
    spendRule?: string;
    x402Accept?: X402AcceptSummary;
    approvalHoldFacts?: ApprovalHoldInput;
    allowRepeatPayment?: boolean;
    fetch?: typeof fetch;
    callApprovalMcp?: typeof callPublicApprovalMcp;
};
export type OfferApprovalResult = {
    approval: ApprovalPayload | null;
    approval_error: ApprovalErrorCode | null;
    approval_pending_note?: string;
    summaryLines: string[];
    reasonCodes: string[];
};
export declare function approvalLinkFeatureEnabled(env: Record<string, string | undefined>, setup: SpendLedgerSetup): boolean;
export declare function refusalTriggersApprovalLink(reasons: string[], spendRule?: string): boolean;
export declare function approvalEligibility(input: Pick<OfferApprovalInput, "solanaPayee" | "method" | "body" | "hasCustomHeaders" | "x402Accept" | "refuseReasons">): {
    ok: true;
    max_amount_usd: number;
    network: string;
} | {
    ok: false;
    reason: string;
};
export type PublicApprovalMcpResponse = {
    kind: "ok";
    body: Record<string, unknown>;
} | {
    kind: "refused";
    reason: string;
    codes?: string[];
} | {
    kind: "rate_limited";
} | {
    kind: "unreachable";
} | {
    kind: "timeout";
};
export declare function callPublicApprovalMcp(args: {
    url: string;
    method: string;
    network: string;
    max_amount_usd: number;
}, opts: {
    mcpUrl: string;
    fetch?: typeof fetch;
    nowMs: number;
    deadlineMs?: number;
}): Promise<PublicApprovalMcpResponse>;
export declare function offerApprovalOnSpendRefusal(input: OfferApprovalInput): Promise<OfferApprovalResult | null>;
export declare function enrichToolPayloadWithApproval(payload: Record<string, unknown>, options: {
    env: Record<string, string | undefined>;
    setup: SpendLedgerSetup;
    nowMs?: number;
    url: string;
    method: string;
    resourceId: string;
    payer: string;
    body?: string;
    headers?: Record<string, string>;
    solanaPayee: boolean;
    allowRepeatPayment?: boolean;
    fetch?: typeof fetch;
    callApprovalMcp?: typeof callPublicApprovalMcp;
}): Promise<Record<string, unknown>>;
export declare function mergeApprovalIntoToolJson<T extends Record<string, unknown>>(payload: T, approval: OfferApprovalResult): T & {
    approval: ApprovalPayload | null;
    approval_error: ApprovalErrorCode | null;
};
