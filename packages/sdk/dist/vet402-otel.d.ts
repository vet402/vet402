/**
 * Optional OpenTelemetry span attributes for vet402 judgments.
 * When `@opentelemetry/api` is not installed, every call is a no-op.
 */
export type Vet402SpanRecord = {
    verdict: string;
    host: string;
    reasonCode: string;
    formulaVersion?: string;
    latencyMs: number;
};
/** @internal Tests only: point the loader at another specifier (for example a missing package). */
export declare function __vet402OtelTestReset(specifier?: string): void;
/**
 * Attach vet402 judgment fields to the current active span, when one exists.
 * Never throws. The first call loads `@opentelemetry/api` once; later calls write
 * synchronously. The active context survives the first await in Node
 * (AsyncLocalStorage), so the first span is not lost.
 */
export declare function recordVet402SpanAttributes(record: Vet402SpanRecord): Promise<void>;
export declare function hostFromUrl(url: string): string;
export declare function primaryReasonCode(codes: readonly string[] | undefined | null, fallback?: string): string;
