import { type Attempt, type Candidate, type Goal, type NextStep } from "../until-delivered/plan.js";
import { type JobChain, type JobRecord, type JobSeller, type JobStore } from "./run.js";
import type { ValidatedOneApprovalTerms } from "./types.js";
type Hex = `0x${string}`;
/**
 * Whether the answer of a shop was the thing that was bought. The caller writes it while the shop's answer is read
 * (`onAnswer` of `sellerOf`), so before the payment is stored as settled. Null means that nothing was written.
 */
export type DeliveryReader = {
    read: (jobId: string) => Promise<{
        state: "delivered" | "not_delivered" | "unknown";
    } | null>;
};
/** One shop that was tried. It is written before the first call for it and never changes. */
export type GoalAttempt = {
    candidate_id: string;
    url: string;
    pay_to: Hex;
    price_units: string;
    refundable: boolean;
    job_id: string;
};
type Done = {
    candidate_id: string;
    spent_units: string;
    remaining_units: string;
};
export type GoalRecord = {
    v: 1;
    rev: number;
    /** `termsId` of the approval this goal started under. It never changes. */
    terms_id: string;
    goal: Goal;
    attempts: GoalAttempt[];
    finished: Done | null;
};
export type GoalStore = {
    read: (id: string) => Promise<GoalRecord | null>;
    /** Writes `next` only when the stored rev is `expectedRev` (`null` when nothing is stored). True means it was written. */
    compareAndSwap: (expectedRev: number | null, next: GoalRecord) => Promise<boolean>;
};
/** `continue`: call again now. `wait`: call again later. Everything else ends the loop. */
export type GoalNext = Exclude<NextStep, {
    next: "buy";
}> | {
    next: "continue";
};
export type GoalStepResult = {
    ok: true;
    did: "nothing" | "recorded_attempt" | "stepped_job";
    next: GoalNext;
    record: GoalRecord | null;
} | {
    ok: false;
    reason: string;
    tx?: Hex;
};
export type GoalInput = {
    goalStore: GoalStore;
    jobStore: JobStore;
    chain: JobChain;
    seller: JobSeller;
    delivery: DeliveryReader;
    terms: ValidatedOneApprovalTerms;
    goal: Goal;
    candidates: () => Promise<readonly Candidate[]>;
};
/**
 * Where one shop stands. This is the only place that turns a job into an attempt, and a pair that is not named here is `unknown`.
 * `step` is what `runOneStep` would do next: start a pull, pay the shop, or only settle what was already sent.
 */
export declare function readAttempt(row: GoalAttempt, job: JobRecord | null, delivery: {
    state: string;
} | null, nowMs: number): {
    attempt: Attempt;
    step: "pull" | "pay" | "settle" | null;
};
/**
 * Takes one goal one step further and sends at most one thing. A shop is written to the goal before the first call for it,
 * and the next shop is chosen only after the last one is known to be unpaid, or paid without a delivery and without a refund to wait for.
 * A shop that was already written gets a pull or a payment only while every shop before it is still over in that sense.
 * After `deadline_ms` nothing new is pulled or paid. Money that a shop refused still goes back to the owner, and money that
 * was pulled but not yet offered to a shop is left for a person (`attempt_late`).
 */
export declare function runGoalStep(input: GoalInput, clock: {
    nowMs: number;
}): Promise<GoalStepResult>;
/** A goal store in one folder on one disk. Use one folder for one `termsId`, and not the folder of the jobs. */
export declare function goalFileStore(input: {
    folder: string;
    termsId: string;
}): GoalStore;
export declare function networkForTerms(terms: Pick<ValidatedOneApprovalTerms, "chain_id">): string;
export {};
