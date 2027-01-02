import { type PlanPullSnapshot } from "./plan-pull.js";
import type { NextDecision, PayPhase, PlannedCall, PullPhase, ValidatedOneApprovalTerms } from "./types.js";
type Hex = `0x${string}`;
/** One purchase. `units` is the exact price. */
export type Job = {
    id: string;
    units: bigint;
    pay_to: Hex;
    url: string;
};
type Transfer = {
    phase: PullPhase;
    tx: Hex | null;
};
export type JobRecord = {
    v: 1;
    rev: number;
    /** `termsId` of the approval this purchase started under. It never changes. */
    terms_id: string;
    job: Job;
    /** `units` is what the chain says was moved, once it was read. */
    pull: Transfer & {
        units: bigint | null;
    };
    pay: {
        phase: PayPhase;
        ref: string | null;
    };
    returned: Transfer;
};
export type JobStore = {
    read: (id: string) => Promise<JobRecord | null>;
    /** Writes `next` only when the stored rev is `expectedRev` (`null` when nothing is stored). True means it was written. */
    compareAndSwap: (expectedRev: number | null, next: JobRecord) => Promise<boolean>;
    /** The other jobs under the same terms: what they pulled, and whether one of them is not finished. */
    others: (id: string) => Promise<{
        spentUnits: bigint | "unknown";
        inFlight: boolean;
    }>;
};
export type JobChain = {
    readAllowances: () => Promise<Pick<PlanPullSnapshot, "permit2Amount" | "permit2ExpirationSec" | "erc20AllowanceToPermit2" | "ownerBalance">>;
    send: (call: PlannedCall) => Promise<Hex>;
    receiptOf: (tx: Hex) => Promise<"success" | "reverted" | "not_found">;
    /** Units of `token` that `tx` moved from one address to the other. */
    movedUnits: (tx: Hex, move: {
        token: Hex;
        from: Hex;
        to: Hex;
    }) => Promise<bigint | "unknown">;
};
/** `rejected_before_send` only when it is certain that no payment can arrive later. */
export type JobSeller = {
    pay: (job: Job) => Promise<{
        state: "settled";
        ref: string;
    } | {
        state: "rejected_before_send";
    } | {
        state: "unknown";
    }>;
};
export type StepResult = {
    ok: true;
    did: "nothing" | "recorded" | "sent_pull" | "called_seller" | "sent_return";
    next: NextDecision;
    record: JobRecord | null;
} | {
    ok: false;
    reason: string;
    tx?: Hex;
};
/**
 * Takes one purchase one step further and sends at most one thing. The caller repeats it while `next.step` is `pull`, `pay`
 * or `return_to_owner`. A transfer that was sent and has no receipt yet gives `ask_human`: a later call reads the receipt again
 * and never sends that transfer again. A return that was reverted moved nothing, so a later call may send it again.
 * `did` names the call that was made. Whether it went out is in `record`.
 * Every send is written to the store as `sent` first. When this process dies after that, or another one wrote first, the next
 * call finds `sent` and does not send again.
 */
export declare function runOneStep(input: {
    store: JobStore;
    chain: JobChain;
    seller: JobSeller;
    terms: ValidatedOneApprovalTerms;
    job: Job;
}, clock: {
    nowMs: number;
}): Promise<StepResult>;
export {};
