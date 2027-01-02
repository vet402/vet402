function sortValue(v: unknown): unknown {
  if (v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map(sortValue);
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o).sort();
  const out: Record<string, unknown> = {};
  for (const k of keys) out[k] = sortValue(o[k]);
  return out;
}

export function stableJsonStringify(value: unknown): string {
  return JSON.stringify(sortValue(value));
}