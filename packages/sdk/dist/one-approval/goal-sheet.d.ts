import { type GoalStore } from "./goal-run.js";
import type { JobChain, JobStore } from "./run.js";
import type { ValidatedOneApprovalTerms } from "./types.js";
export type TriedStatus = "not_paid" | "paid_delivered" | "paid_not_delivered" | "paid_delivery_unknown" | "payment_unknown" | "in_progress";
/** Amounts are what the chain shows for that transaction, in units of the token. Null means unknown, never zero. */
export type TriedShop = {
    url: string;
    pay_to: string;
    price_units: string;
    status: TriedStatus;
    pulled_units: string | null;
    paid_units: string | null;
    returned_units: string | null;
    pull_tx: string | null;
    pay_tx: string | null;
    return_tx: string | null;
    answer: {
        sha256: string;
        bytes: number;
    } | null;
};
export type GoalSheet = {
    goal_id: string;
    finished: boolean;
    tried: TriedShop[];
    /** Null when one amount it needs is unknown. */
    totals: {
        approved_units: string;
        paid_to_shops_units: string | null;
        returned_to_owner_units: string | null;
        /** Pulled from the owner, and neither paid nor returned. */
        held_by_agent_units: string | null;
        left_units: string | null;
    };
};
/**
 * What one goal did: every shop that was tried, what each was paid, and where the money is. It only reads.
 * A refund that a shop sends later is not looked for.
 */
export declare function goalSheet(input: {
    goalId: string;
    terms: ValidatedOneApprovalTerms;
    goalStore: Pick<GoalStore, "read">;
    jobStore: Pick<JobStore, "read">;
    delivery: {
        read: (jobId: string) => Promise<{
            state: "delivered" | "not_delivered" | "unknown";
        } | null>;
        readAnswer: (jobId: string) => Promise<{
            sha256: string;
            bytes: number;
        } | null>;
    };
    chain: Pick<JobChain, "movedUnits">;
}): Promise<{
    ok: true;
    sheet: GoalSheet;
} | {
    ok: false;
    reason: string;
}>;
