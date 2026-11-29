import { type Vet402SpanRecord } from "./vet402-otel.js";
export type Vet402ResourceCheckOptions = {
    fetch?: typeof fetch;
    apiBase?: string;
    method?: string;
    recordSpan?: boolean;
};
export type Vet402ResourceCheckResult = Vet402SpanRecord & {
    recommendation: string | null;
    degraded: boolean;
    blockedByPolicy: boolean;
};
/**
 * The URL as it is sent to vet402: no user:password, no fragment, no credential-like query names.
 * Exported for tests.
 */
export declare function urlForVet402Lookup(resourceUrl: string): string;
export declare function vet402GuardWouldBlock(result: Pick<Vet402ResourceCheckResult, "recommendation" | "degraded" | "blockedByPolicy"> & {
    verdict?: string;
}): boolean;
/**
 * Resolve a resource URL and read the payer decision; returns span-oriented fields.
 */
export declare function checkVet402Resource(resourceUrl: string, options?: Vet402ResourceCheckOptions): Promise<Vet402ResourceCheckResult>;
