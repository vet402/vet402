import type { AnswerResult, Forecast, ProofAnchor, ShareEntry } from "./types.js";
export type DayPurchase = {
    shop: string;
    station: string;
    local_date: string;
    at_ms: number;
    state: "in_flight" | "delivered" | "not_delivered" | "not_paid" | "unknown";
    /** The amount that was signed for, also while the outcome is open. 0 when nothing was paid. */
    paid_units: number;
    receipt_sha256: string | null;
    read: {
        value_dc: number;
        period_start_ms: number;
        period_end_ms: number;
    } | null;
};
export type DayConfig = {
    role: string;
    shops: readonly [string, string];
    stations: readonly string[];
    price_cap_units: number;
    day_budget_units: number;
    started_ms: number;
    shares: readonly ShareEntry[];
    last_review_ms: number;
};
export type DayHistory = {
    purchases: readonly DayPurchase[];
    forecasts: readonly {
        forecast: Forecast;
        anchor: ProofAnchor | null;
    }[];
    observations: readonly {
        station: string;
        local_date: string;
        answer: AnswerResult;
    }[];
};
export type DayAction = {
    do: "buy";
    shop: string;
    station: string;
    local_date: string;
    max_units: number;
} | {
    do: "fix";
    forecast: Forecast;
} | {
    do: "anchor";
    sha256: string;
} | {
    do: "observe";
    station: string;
    local_date: string;
    from_ms: number;
    to_ms: number;
} | {
    do: "review";
    shares: ShareEntry[];
    reason: string;
};
export type DaySummary = {
    /** City days that were asked about. */
    asked: number;
    fixed: number;
    before_start: number;
    scored: number;
    unscored: {
        reason: string;
        n: number;
    }[];
    /** `mean_dc` is in tenths of a degree, rounded to one decimal. Null when nothing was scored. */
    error_by_shop: {
        shop: string;
        n: number;
        mean_dc: number | null;
    }[];
    usable_days: number;
    needed_days: 14;
};
export type DayPlan = {
    ok: true;
    actions: DayAction[];
    summary: DaySummary;
} | {
    ok: false;
    problems: string[];
};
/** How much of a budget each shop may get in one day. Rounded down, and what is left over goes to nobody. */
export declare function shopDayCaps(input: {
    shares: readonly ShareEntry[];
    budget_units: number;
}): {
    ok: true;
    caps: {
        shop: string;
        units: number;
    }[];
} | {
    ok: false;
    problems: string[];
};
/** Throws when this purchase could not be part of a history. */
export declare function checkPurchase(p: DayPurchase, nowMs: number): void;
/** Throws when this answer could not be part of a history. */
export declare function checkAnswer(a: AnswerResult): void;
/**
 * What a forecast buyer does now: buy, fix, anchor, observe and review, in this order. Pure, and worked out
 * from the whole history each time. The caller stores a purchase as `in_flight` before it pays.
 *
 * On UTC day D it asks both shops for a later day (`target` of the kind, D+2 for weather), so the record is anchored before that day starts.
 * These purchases do not follow the shares: both shops are needed to compare them. The shares only cap what the
 * role may spend on other forecasts (`shopDayCaps`).
 */
export declare function nextDayActions(input: {
    config: DayConfig;
    history: DayHistory;
}, clock: {
    nowMs: number;
}): DayPlan;
