/**
 * Shared GET /find for quoteFindAndBuy and buyFindAndBuy with plain_get + max_usd filters.
 */
import { type FindBuySource } from "./find-buy-job.js";
export declare const MAX_FIND_BUY_CANDIDATES = 3;
export type FindLeftOut = {
    not_get: number;
    input_required: number;
    unknown: number;
    bad_amount: number;
    over_max: number;
};
export type FindBuyCandidatesOptions = {
    apiUrl?: string;
    fetch?: typeof fetch;
    checkTimeoutMs: number;
    maxCandidates?: number;
};
export type FindBuyCandidatesOk = {
    status: "ok";
    urls: string[];
    protectRefund: "unknown" | "available" | "none";
    leftOut?: FindLeftOut;
};
export type FindBuyCandidatesResult = FindBuyCandidatesOk | {
    status: "unavailable";
};
/** Micro-USD to a decimal USD string without floating point (10000n → "0.01"). */
export declare function microsToMaxUsdDecimal(micros: bigint): string;
/** User-facing hint when find returns no payable rows and left_out explains why. */
export declare function summarizeFindEmptyFromLeftOut(leftOut: FindLeftOut | undefined): string | undefined;
export declare function findBuyCandidates(source: FindBuySource, capMicros: bigint, options: FindBuyCandidatesOptions): Promise<FindBuyCandidatesResult>;
