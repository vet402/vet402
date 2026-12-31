import type { ApprovalHoldInput, SpendLedger } from "@vet402/sdk";
import type { SpendLedgerSetup } from "./spend-ledger-env.js";
export declare const APPROVAL_LINK_ENV = "VET402_APPROVAL_LINK";
export declare const APPROVAL_MCP_URL_ENV = "VET402_APPROVAL_MCP_URL";
export declare const DEFAULT_APPROVAL_MCP_URL = "https://vet402.com/mcp";
export declare const APPROVAL_REQUEST_TIMEOUT_MS = 8000;
/** In-process approval-link tests only (import hook). Not env or tool input. */
export declare const approvalRequestTestHooks: {
    timeoutMsOverride: number | undefined;
};
/** Same value as BASE_USDC in @vet402/sdk (pinned by a test). */
export declare const APPROVAL_BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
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
    getNowMs?: () => number;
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
    kind: "connect_failed";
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
    getNowMs?: () => number;
}): Promise<PublicApprovalMcpResponse>;
/** Hostname for browser approval links (vet402.com in production; tests with a local MCP mock use the same host). */
export declare function approvalSiteHostname(env: Record<string, string | undefined>): string;
export declare function isTrustedApprovalUrl(url: string, env: Record<string, string | undefined>): boolean;
export declare function sellerRefusedSummary(structured: Record<string, unknown>): string;
/**
 * One unpaid request to the seller, for an approval link after a refusal above the ceiling. It signs nothing and sends
 * no payment header. Undefined for a URL that cannot be paid, and when the seller does not ask this payee's price, or asks no more than the ceiling.
 */
export declare function readSellerOffer(input: {
    url: string;
    method: string;
    payee: string;
    ceilingUsd: number;
    fetch: typeof fetch;
}): Promise<X402AcceptSummary | undefined>;
export declare function offerApprovalOnSpendRefusal(input: OfferApprovalInput): Promise<OfferApprovalResult | null>;
/** Attach approval fields to early index refusals (spend setup broken before pay runs). */
export declare function enrichEarlyRefusalPayload(payload: Record<string, unknown>, env: Record<string, string | undefined>, setup: SpendLedgerSetup): Record<string, unknown>;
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
    getNowMs?: () => number;
}): Promise<Record<string, unknown>>;
export declare function stripInternalApprovalFields<T extends Record<string, unknown>>(payload: T): T;
export declare function mergeApprovalIntoToolJson<T extends Record<string, unknown>>(payload: T, approval: OfferApprovalResult): T & {
    approval: ApprovalPayload | null;
    approval_error: ApprovalErrorCode | null;
};
