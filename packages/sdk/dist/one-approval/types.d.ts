export type OneApprovalTerms = {
    owner: `0x${string}`;
    spender: `0x${string}`;
    chain_id: number;
    token: `0x${string}`;
    total_units: string;
    expires_at_ms: number;
    purpose: string;
};
export type ValidatedOneApprovalTerms = OneApprovalTerms & {
    totalUnits: bigint;
    expiresAtMs: number;
};
export type PullPhase = "none" | "sent" | "confirmed" | "failed" | "unknown";
export type PayPhase = "none" | "sent" | "settled" | "rejected_before_send" | "unknown";
export type FlowSnapshot = {
    pull: PullPhase;
    pay: PayPhase;
};
export type NextStep = "pull" | "pay" | "done" | "return_to_owner" | "ask_human";
export type NextDecision = {
    step: "pull" | "pay" | "done" | "ask_human";
} | {
    step: "return_to_owner";
    units: bigint;
};
export type PermissionShortfall = "owner_balance" | "erc20_approve_permit2" | "permit2_allowance" | "terms_expired" | "permit2_unlimited" | "permit2_above_terms";
export type ReadPermissionResult = {
    status: "unknown";
} | {
    status: "ok";
    usableUnits: bigint;
    shortfall: PermissionShortfall | null;
};
export type PlannedCall = {
    from: `0x${string}`;
    to: `0x${string}`;
    data: `0x${string}`;
};
