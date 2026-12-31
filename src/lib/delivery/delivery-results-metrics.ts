// Host-level latency and L2 counts for /delivery/results (same window as delivery-results.ts).

/** Rows with an L2 outcome other than not_checked (export vocabulary). */
export const L2_SCHEMA_COMPARED_VALUES = ["match", "mismatch", "no_declaration"] as const;

export function l2SchemaComparedSql(puAlias: string): string {
  const list = L2_SCHEMA_COMPARED_VALUES.map((v) => `'${v}'`).join(", ");
  return `${puAlias}.l2_schema IN (${list})`;
}

/** Public copy: what latency_ms measures on this page (one sentence, no semicolons). */
export const DELIVERY_RESULTS_LATENCY_MS_NOTE =
  "Median paid latency_ms is the median over settled purchases with a recorded latency_ms in the fixed 30-day window, measured from the start of the purchase attempt to the end of reading the paid response body, or to the point where vet402 stopped reading past its size cap.";

export function medianLatencyMs(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.round(n);
}