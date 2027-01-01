import type { PlannedCall, ValidatedOneApprovalTerms } from "./types.js";
export type PlanPullSnapshot = {
    priceUnits: bigint;
    /** What the ledger says was pulled under these terms, with every pull that is not known to have failed. */
    spentUnits: bigint | "unknown";
    permit2Amount: bigint | "unknown";
    permit2ExpirationSec: bigint | "unknown";
    erc20AllowanceToPermit2: bigint | "unknown";
    ownerBalance: bigint | "unknown";
    inFlightPayment: boolean;
};
export type PlanPullResult = {
    ok: true;
    call: PlannedCall;
} | {
    ok: false;
    reason: string;
};
export type PlanPullInput = {
    terms: ValidatedOneApprovalTerms;
    nowMs: number;
    snapshot: PlanPullSnapshot;
};
/**
 * Build a single exact Permit2 transferFrom pull, or refuse when caps / timing / in-flight disagree.
 */
export declare function planPull(input: PlanPullInput): PlanPullResult;
