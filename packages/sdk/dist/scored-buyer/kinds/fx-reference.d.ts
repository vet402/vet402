import type { Kind } from "../kind.js";
import type { AnswerResult } from "../types.js";
/** A day on which the European Central Bank publishes: Monday to Friday, without the closing days of TARGET. */
export declare function isBankDay(date: string): boolean;
/** The euro reference rate that the European Central Bank publishes on a bank day. */
export declare const fxReference: Kind;
/**
 * The rate of one day, from the text of https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml. The caller fetches it.
 * A day that is missing between two published days has no answer.
 */
export declare function ecbAnswer(input: {
    xml: string;
    subject: string;
    date: string;
    now_ms: number;
    fetched_at_ms: number;
}): AnswerResult;
