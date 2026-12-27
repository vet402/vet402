function isPlain(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Delivery rate over conclusive attempts (`n_attempts − n_inconclusive`).
 * No usable counts → null, which fails a written minDeliveryRate floor.
 */
export function deliveryRateOf(decision: unknown): number | null {
  if (!isPlain(decision) || !isPlain(decision.facts) || !isPlain(decision.facts.l1)) return null;
  const l1 = decision.facts.l1;
  const delivered = l1.n_delivered;
  const attempts = l1.n_attempts;
  if (typeof delivered !== "number" || typeof attempts !== "number") return null;
  if (!Number.isFinite(delivered) || !Number.isFinite(attempts) || delivered < 0 || attempts < 0) return null;
  const rawInconclusive = l1.n_inconclusive;
  const inconclusive =
    typeof rawInconclusive === "number" && Number.isFinite(rawInconclusive) && rawInconclusive >= 0
      ? rawInconclusive
      : 0;
  const conclusive = attempts - inconclusive;
  if (!(conclusive > 0)) return null;
  return delivered / conclusive;
}