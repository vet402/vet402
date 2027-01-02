import { type DayConfig, type DayPurchase, type DaySummary } from "./day.js";
import { type ScoredStore } from "./history-file.js";
import type { AnswerResult, ProofAnchor } from "./types.js";
/** `shares` is the split before the first review. */
export type ScoredDayConfig = Omit<DayConfig, "last_review_ms">;
export type PayOutcome = Pick<DayPurchase, "state" | "paid_units" | "receipt_sha256" | "read">;
export type ScoredDayDeps = {
    pay(input: {
        shop: string;
        station: string;
        local_date: string;
        max_units: number;
    }): Promise<PayOutcome>;
    /** What came of a payment whose outcome is open. `not_paid` only when it can no longer be paid, and `unknown` when it is not clear. */
    settle(purchase: DayPurchase): Promise<PayOutcome>;
    /** Null while the record is not anchored yet. */
    anchor(sha256: string): Promise<ProofAnchor | null>;
    observe(input: {
        station: string;
        local_date: string;
        from_ms: number;
        to_ms: number;
    }): Promise<AnswerResult>;
};
export type DidEntry = {
    do: string;
    shop?: string;
    station?: string;
    local_date?: string;
    sha256?: string;
    result: string;
};
export type ScoredDayResult = {
    ok: true;
    did: DidEntry[];
    summary: DaySummary;
    stopped: "another_run" | "pay_unknown" | null;
} | {
    ok: false;
    did: DidEntry[];
    problems: string[];
};
/**
 * One run of a scored buyer: settle what is open, buy, then fix, anchor, observe and review. `nextDayActions` decides
 * all of it. A run can stop anywhere, and the next one goes on from the stored history. Nothing is paid before the
 * purchase is stored as `in_flight`, and a stored purchase is never paid again.
 */
export declare function runScoredDay(input: {
    config: ScoredDayConfig;
    store: ScoredStore;
    deps: ScoredDayDeps;
    nowMs: () => number;
}): Promise<ScoredDayResult>;
