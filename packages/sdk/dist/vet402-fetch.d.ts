/**
 * createVet402Fetch: a fetch-shaped wrapper around pay().
 * No vet402 judgment or signing lives here. pay() owns all of that.
 */
import { type PayOptions, type PayResult } from "./pay.js";
export declare const MAX_REQUEST_BODY_BYTES: number;
export declare class Vet402RefusedError extends Error {
    readonly result: PayResult;
    constructor(result: PayResult);
}
export declare class Vet402PayFailedError extends Error {
    readonly result: PayResult;
    constructor(result: PayResult);
}
/** Thrown when `createVet402Fetch` rejects after `pay()` because the caller's `AbortSignal` aborted. */
export type Vet402AbortError = DOMException & {
    readonly vet402PayResult: PayResult;
    cause: unknown;
};
/** Turns fetch arguments into pay() arguments. Also used by wrapFetchWithSafePay. */
export declare function toPayArgs(input: RequestInfo | URL, init?: RequestInit): Promise<{
    url: string;
    init: RequestInit | undefined;
}>;
/**
 * Returns a function with the same call shape as fetch. Each call runs pay() for that URL.
 * A 2xx Response means the seller answered after payment or asked for no payment. It does not
 * by itself prove the paid body arrived. Read pay()'s PayResult fields when that matters.
 */
export declare function createVet402Fetch(options: PayOptions): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
