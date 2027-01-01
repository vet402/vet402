import type { AnswerResult, ObservationRow, TempMaxQuestion } from "./types.js";
/**
 * The caller keeps the first scored or unscored answer for good. pending and incomplete are asked again.
 */
export declare function answerOf(input: {
    question: TempMaxQuestion;
    rows: readonly ObservationRow[];
    complete: boolean;
    now_ms: number;
    fetched_at_ms: number;
}): AnswerResult;
