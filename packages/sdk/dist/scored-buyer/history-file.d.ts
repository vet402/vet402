import { type DayHistory, type DayPurchase } from "./day.js";
import type { AnswerResult, Forecast, ProofAnchor, ShareEntry } from "./types.js";
export type HistoryRecord = {
    kind: "purchase";
    purchase: DayPurchase;
} | {
    kind: "forecast";
    forecast: Forecast;
} | {
    kind: "anchor";
    anchor: ProofAnchor;
} | {
    kind: "observation";
    station: string;
    local_date: string;
    answer: AnswerResult;
} | {
    kind: "review";
    n: number;
    at_ms: number;
    shares: readonly ShareEntry[];
    reason: string;
};
export type StoredReview = Extract<HistoryRecord, {
    kind: "review";
}>;
export type ScoredSnapshot = {
    history: DayHistory;
    reviews: StoredReview[];
};
export type ScoredStore = {
    read(): ScoredSnapshot;
    add(record: HistoryRecord): boolean;
};
/** The stored history cannot be used, or a record does not fit it. The message is one of a few fixed words. */
export declare class HistoryError extends Error {
}
/**
 * Everything a scored buyer knows, in one folder on one disk. One record is one file, made with `link` and never
 * changed or removed. Of all processes that write the same file exactly one wins, and there is no lock to leave behind.
 * A file that cannot be read is an error, never an empty history.
 */
export declare function scoredHistory(input: {
    folder: string;
}): ScoredStore;
