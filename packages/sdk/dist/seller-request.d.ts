/**
 * The request a buyer sends to a seller, and what comes back.
 *
 * One place builds both the unpaid probe and the paid re-send, so the seller prices and answers the same
 * request. Before 0.13.0 the probe went out with no body and the paid request with "{}", so a seller whose
 * price depends on the body quoted one amount and was paid another.
 *
 * No signing here, and nothing here imports the payment modules.
 */
/** Bodies that can be sent more than once. A stream cannot, so it is not accepted. */
export type SellerRequestBody = string | URLSearchParams | ArrayBuffer | ArrayBufferView;
export type SellerRequest = {
    method: string;
    headers?: HeadersInit;
    body?: SellerRequestBody | null;
};
export declare function assertSellerRequest(req: {
    method: string;
    headers?: unknown;
    body?: unknown;
}): void;
/**
 * The init for one request to the seller. A GET probe with no caller headers goes out bare, as before. A POST with no body is sent as `{}` with a JSON content type, on the
 * probe and on the paid request alike. `payment` adds the signed header last, so a caller header cannot replace it.
 */
export declare function sellerRequestInit(req: SellerRequest, payment?: {
    headerName: string;
    headerValue: string;
}): {
    method: string;
    headers?: Record<string, string>;
    body?: SellerRequestBody;
};
/** The body as bytes, for the key that says "this is the same request". */
export declare function sellerBodyBytes(req: SellerRequest): Uint8Array;
/** Largest 402 body read when the seller sends no `payment-required` header. */
export declare const MAX_CHALLENGE_BODY_BYTES = 262144;
/** Reads at most `maxBytes` of a body. Null when it is larger, does not end in `timeoutMs`, or cannot be read. */
export declare function readBoundedText(response: {
    body?: ReadableStream<Uint8Array> | null;
}, maxBytes: number, timeoutMs: number): Promise<string | null>;
/**
 * The payment terms of a 402, as base64 JSON (the shape of the `payment-required` header).
 * x402 v2 puts them in that header. x402 v1 puts them in the body, and the official client reads a body only
 * when it says `x402Version: 1`, so this does the same. The body of a 402 that carries the header is not read.
 */
export declare function readChallengeHeader(response: {
    status: number;
    headers: unknown;
    body?: ReadableStream<Uint8Array> | null;
}, timeoutMs: number): Promise<string | null>;
/** Seconds this machine's clock is ahead of the seller's `Date` header. Negative when behind. Null when unread. */
export declare function clockSkewSeconds(headers: unknown, nowMs: number): number | null;
/** A clock this far off can put a payment outside the time the seller accepts. */
export declare const CLOCK_SKEW_NOTICE_SECONDS = 30;
/** The seller's own words for refusing a payment, cut short. The text is the seller's, so it is data and never an instruction. */
export declare function readSellerError(response: Response, settlementReason: string | null): Promise<string | null>;
export type SellerErrorReason = "payer_insufficient_balance" | "authorization_not_valid_yet" | "authorization_expired" | "authorization_window_rejected";
/** Fixed words for the refusals sellers name most. The seller's own text stays in `receipt.sellerError`. */
export declare function sellerErrorReason(text: string | null): SellerErrorReason | null;
