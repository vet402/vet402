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

type ActiveSpan = { isRecording(): boolean; setAttribute(key: string, value: string | number | boolean): void };
type TraceApi = { getActiveSpan(): ActiveSpan | undefined };

// Loaded by a variable specifier through dynamic import, so tsc and bundlers never
// follow it as a static dependency, and browser / edge builds do not need `node:module`
// (same pattern as `loadSolanaWeb3`). Missing package => null, and every call is a no-op.
let otelSpecifier = "@opentelemetry/api";
let traceApi: TraceApi | null | undefined;
let loading: Promise<TraceApi | null> | undefined;

function loadTraceApi(): Promise<TraceApi | null> {
  if (traceApi !== undefined) return Promise.resolve(traceApi);
  if (!loading) {
    const specifier = otelSpecifier;
    loading = import(/* @vite-ignore */ /* webpackIgnore: true */ specifier)
      .then((mod: { trace?: TraceApi; default?: { trace?: TraceApi } }) => {
        const t = mod?.trace ?? mod?.default?.trace;
        traceApi = t && typeof t.getActiveSpan === "function" ? t : null;
        return traceApi;
      })
      .catch(() => {
        traceApi = null;
        return null;
      });
  }
  return loading;
}

/** @internal Tests only: point the loader at another specifier (for example a missing package). */
export function __vet402OtelTestReset(specifier = "@opentelemetry/api"): void {
  otelSpecifier = specifier;
  traceApi = undefined;
  loading = undefined;
}

function setAttributes(span: ActiveSpan, record: Vet402SpanRecord): void {
  if (!span.isRecording()) return;
  span.setAttribute("vet402.verdict", record.verdict);
  span.setAttribute("vet402.host", record.host);
  span.setAttribute("vet402.reason_code", record.reasonCode);
  span.setAttribute("vet402.latency_ms", record.latencyMs);
  if (record.formulaVersion !== undefined && record.formulaVersion !== "") {
    span.setAttribute("vet402.formula_version", record.formulaVersion);
  }
}

/**
 * Attach vet402 judgment fields to the current active span, when one exists.
 * Never throws. The first call loads `@opentelemetry/api` once; later calls write
 * synchronously. The active context survives the first await in Node
 * (AsyncLocalStorage), so the first span is not lost.
 */
export function recordVet402SpanAttributes(record: Vet402SpanRecord): Promise<void> {
  const write = (trace: TraceApi | null) => {
    if (!trace) return;
    try {
      const span = trace.getActiveSpan();
      if (span) setAttributes(span, record);
    } catch {
      // Observability must never change the judgment path.
    }
  };
  if (traceApi !== undefined) {
    write(traceApi);
    return Promise.resolve();
  }
  return loadTraceApi().then(write);
}

export function hostFromUrl(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

export function primaryReasonCode(codes: readonly string[] | undefined | null, fallback = "none"): string {
  if (!codes || codes.length === 0) return fallback;
  const first = codes[0];
  return typeof first === "string" && first.length > 0 ? first : fallback;
}

// Start the one-time load at module evaluation so the first judgment (which waits on the
// network) finds the API already loaded and writes synchronously into the caller's span.
void loadTraceApi();
