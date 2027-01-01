import type { DayDiff, NextSharesResult, ShareEntry } from "./types.js";
export declare function nextShares(input: {
    shares: readonly ShareEntry[];
    /** From pairedDays. diff is the error of shops[0] minus the error of shops[1]. */
    shops: readonly [string, string];
    days: readonly DayDiff[];
    last_review_ms: number;
    now_ms: number;
}): NextSharesResult;
