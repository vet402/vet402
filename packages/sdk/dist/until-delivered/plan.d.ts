/**
 * What to do next for one job that must end with one delivered answer: buy from the next shop, wait,
 * stop, or ask a person. Pure: no network, no key, no clock of its own.
 *
 * All amounts are units of `goal.token` on `goal.network`. An attempt is one shop, oldest first, and a shop
 * is tried once. `paid_units` is the amount that was signed for, also while the outcome is not known.
 */
export type AttemptState = "not_paid" | "in_flight" | "delivered" | "not_delivered" | "unknown";
export type RefundState = "none" | "promised" | "sent" | "final" | "unknown";
export type Goal = {
    id: string;
    network: string;
    token: string;
    total_units: string;
    max_per_call_units: string;
    max_attempts: number;
    deadline_ms: number;
};
/** `final` means read on the chain as irreversible, with `units` and `tx` from that reading. */
export type Refund = {
    state: RefundState;
    units: string;
    tx: string;
    by_ms: number;
};
export type Attempt = {
    candidate_id: string;
    url: string;
    pay_to: string;
    paid_units: string;
    state: AttemptState;
    refund: Refund | null;
};
export type Candidate = {
    id: string;
    url: string;
    pay_to: string;
    network: string;
    token: string;
    price_units: string;
    refundable: boolean;
    verdict: string;
};
type Amounts = {
    spent_units?: string;
    remaining_units?: string;
};
export type NextStep = Amounts & ({
    next: "buy";
    candidate_id: string;
    max_units: string;
} | {
    next: "wait";
    until_ms: number;
    why: "in_flight" | "refund_pending";
} | {
    next: "done";
    candidate_id: string;
} | {
    next: "stop";
    reason: "invalid_input" | "max_attempts" | "max_tries" | "deadline" | "no_candidate" | "budget";
} | {
    next: "ask_human";
    reason: string;
});
export declare function planNext(input: {
    goal: Goal;
    attempts: readonly Attempt[];
    candidates: readonly Candidate[];
}, clock: {
    nowMs: number;
}): NextStep;
export {};
