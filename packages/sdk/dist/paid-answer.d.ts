/**
 * The seller's answer to a signed payment, read to its end.
 *
 * Headers alone do not show that anything was bought. A connection can break in the middle of the body, the body can
 * be empty, or it can never end. So the body is read here, inside a time and a size limit, before the payment counts
 * as answered. What arrived is always handed back, also when the rest did not. Nothing here throws.
 */
/** Largest answer held in memory. Bytes are counted after decompression. */
export declare const DEFAULT_MAX_RESPONSE_BYTES: number;
/** Longest wait for the whole body, counted from the headers. */
export declare const DEFAULT_RESPONSE_BODY_TIMEOUT_MS = 120000;
/** "complete": the body ended by itself. "empty": it ended and holds nothing. The rest stopped before the end. */
export type AnswerReading = "complete" | "empty" | "cut" | "late" | "too_large";
export type PaidAnswer = {
    response: Response;
    reading: AnswerReading;
};
/** Reason codes added to a result whose answer did not arrive whole. */
export declare function answerReasons(reading: AnswerReading): string[];
export declare function assertAnswerLimits(input: {
    maxResponseBytes?: unknown;
    responseBodyTimeoutMs?: unknown;
}): void;
/**
 * A Response with the seller's status and headers over bytes that already arrived. `new Response` refuses a body on
 * 204, 205 and 304 and every status outside 200 to 599, so those are built as 200 and then say what the seller said.
 */
export declare function answerFromBytes(from: Response, chunks: readonly Uint8Array[]): Response;
/** Reads the body of one answer. The Response handed back holds everything that arrived. */
export declare function readPaidAnswer(response: Response, limits?: {
    maxBytes?: number;
    timeoutMs?: number;
}): Promise<PaidAnswer>;
