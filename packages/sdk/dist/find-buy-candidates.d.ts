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
export declare function findBuyCandidates(source: FindBuySource, capMicros: bigint, options: FindBuyCandidatesOptions): Promise<FindBuyCandidatesResult>;
