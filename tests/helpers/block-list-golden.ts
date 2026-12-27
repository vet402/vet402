/** 名簿なしの golden 比較から除く欄（試験名に列挙する）。 */
export const BLOCK_LIST_GOLDEN_STRIP_TOP = [
  "as_of",
  "receipt",
  "scored_at",
  "signature_envelope",
  "Vet402-Signature",
] as const;

const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;

export function stripBlockListGoldenValue(value: unknown): unknown {
  if (typeof value === "string" && ISO_TIMESTAMP_RE.test(value)) return undefined;
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value
      .map(stripBlockListGoldenValue)
      .filter((entry) => entry !== undefined);
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if ((BLOCK_LIST_GOLDEN_STRIP_TOP as readonly string[]).includes(k)) continue;
    const stripped = stripBlockListGoldenValue(v);
    if (stripped !== undefined) out[k] = stripped;
  }
  return out;
}

export function stableJson(value: unknown): string {
  return JSON.stringify(stripBlockListGoldenValue(value));
}