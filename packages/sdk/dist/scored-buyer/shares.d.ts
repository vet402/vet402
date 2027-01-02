import type { DayDiff, ManyDay, NextSharesResult, ShareEntry } from "./types.js";
export declare function nextShares(input: {
    shares: readonly ShareEntry[];
    /** From pairedDays. diff is the error of shops[0] minus the error of shops[1]. */
    shops: readonly [string, string];
    days: readonly DayDiff[];
    last_review_ms: number;
    now_ms: number;
}): NextSharesResult;
/** The bar for t, in quarters, by the number of shops. Chosen with scripts/simulate-shares.mjs. */
export declare const T_QUARTERS: Readonly<Record<number, number>>;
/**
 * `nextShares` for 2 to 5 shops. Each pair is compared on the days that both have a score, and at most one pair moves per review.
 * Two shops follow the two-shop rule exactly.
 */
export declare function nextSharesMany(input: {
    shares: readonly ShareEntry[];
    days: readonly ManyDay[];
    last_review_ms: number;
    now_ms: number;
}, tQuarters?: number): NextSharesResult;
