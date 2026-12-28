import { type Vet402SpanRecord } from "./vet402-otel.js";
import { isLocalHost } from "./local-host.js";
export type Vet402ResourceCheckOptions = {
    fetch?: typeof fetch;
    apiBase?: string;
    /** Sent as Authorization: Bearer on resolve and decision only (same trimming as safePay / beforePay). */
    apiKey?: string;
    method?: string;
    /**
     * The network the payment is made on, as CAIP-2 or a name such as "base" or "solana". Without it vet402 reads the
     * Base listing first, which can differ from the listing on another network. Pass it when you know it.
     */
    network?: string;
    recordSpan?: boolean;
    /** Stops the two vet402 reads (resolve, decision) when it fires. */
    signal?: AbortSignal | null;
};
export type Vet402ResourceCheckResult = Vet402SpanRecord & {
    recommendation: string | null;
    degraded: boolean;
    blockedByPolicy: boolean;
    /** The network this answer was asked for. Null when `network` was not passed. */
    network: string | null;
};
/**
 * The URL as it is sent to vet402: no user:password, no fragment, no credential-like query names.
 * An http:// URL is looked up as its https:// twin. vet402 lists https URLs only, so the http form
 * can never be a listing itself, and a seller that redirects http to https would otherwise let a
 * BLOCK listing through (F17). Looking up the https twin is the same as "either form is BLOCK".
 * Exported for tests.
 */
export declare function urlForVet402Lookup(resourceUrl: string): string;
export { isLocalHost };
/** True when beforePay does not ask vet402 (local, non-HTTP, or vet402's own API). */
export declare function vet402SkipsResourceLookup(resourceUrl: string, apiBase?: string): boolean;
export declare function vet402GuardWouldBlock(result: Pick<Vet402ResourceCheckResult, "recommendation" | "degraded" | "blockedByPolicy"> & {
    verdict?: string;
}): boolean;
/**
 * Resolve a resource URL and read the payer decision; returns span-oriented fields.
 */
export declare function checkVet402Resource(resourceUrl: string, options?: Vet402ResourceCheckOptions): Promise<Vet402ResourceCheckResult>;
