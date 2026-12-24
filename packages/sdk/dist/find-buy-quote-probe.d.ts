import type { X402Accept } from "./pay-or-refuse.js";
export type QuoteProbeFreeSnapshot = {
    status: number;
    body: string;
    contentType?: string;
};
export type QuoteProbeResult = {
    ok: true;
    accept: X402Accept;
} | {
    ok: false;
    reason: "unreadable" | "no_payment" | "unsupported";
    probeFreeSnapshot?: QuoteProbeFreeSnapshot;
};
/** One unsigned GET to read Base USDC 402 terms. No payment headers are sent. */
export declare function probeSellerQuote402(url: string, fetchFn: typeof fetch, timeoutMs?: number): Promise<QuoteProbeResult>;
