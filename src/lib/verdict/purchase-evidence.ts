/**
 * Words next to a verdict: how many signed purchases are in the window, and how
 * many days since the last one. Display only. recommendation and rules_version
 * do not read this.
 *
 * The count is delivery.paid_attempts (the window). The check document has no
 * all-time purchase total and no days_since_last_purchase field. The age is
 * computed from evidence_age.last_paid_test_at (or delivery.last_attempt_at)
 * and as_of.
 */

/** One signed purchase in the window is too small a sample to sit unlabeled. */
export const THIN_PURCHASE_COUNT = 1;
/** A last purchase this many days ago, or older, is stale on the display. */
export const STALE_PURCHASE_DAYS = 14;

const DAY_MS = 86_400_000;

/**
 * Days from `at` to `asOf`, one decimal, same rounding the public
 * days_since_last_delivery number uses. Null when either instant is missing
 * or unreadable.
 */
export function daysSinceIso(at: string | null | undefined, asOf: string | null | undefined): number | null {
  if (!at || !asOf) return null;
  const then = new Date(at).getTime();
  const now = new Date(asOf).getTime();
  if (!Number.isFinite(then) || !Number.isFinite(now)) return null;
  return Math.max(0, Math.round(((now - then) / DAY_MS) * 10) / 10);
}

/** Newest readable instant. Display helper for rows that already carry attemptedAt. */
export function newestIso(values: readonly (string | null | undefined)[]): string | null {
  let best: { iso: string; t: number } | null = null;
  for (const iso of values) {
    if (!iso) continue;
    const t = new Date(iso).getTime();
    if (!Number.isFinite(t)) continue;
    if (!best || t > best.t) best = { iso, t };
  }
  return best?.iso ?? null;
}

export type PurchaseEvidenceInput = {
  /** Signed purchases in the window (delivery.paid_attempts). Null when that field is absent. */
  purchaseCount: number | null;
  /** Days since the last signed purchase. Null when the timestamp is absent. */
  daysSinceLastPurchase: number | null;
  /** The window the count belongs to. Null when the response names no window. */
  windowDays: number | null;
};

function agePhrase(days: number): string {
  const whole = Math.floor(days);
  if (whole === 0) return "last purchase less than a day ago";
  return `last purchase ${whole} ${whole === 1 ? "day" : "days"} ago`;
}

/** One line for the verdict. Count and age always. Labels only at the thresholds above. */
export function purchaseEvidenceLine(data: PurchaseEvidenceInput): string {
  const flags: string[] = [];
  if (data.purchaseCount === THIN_PURCHASE_COUNT) flags.push("thin evidence");
  if (data.daysSinceLastPurchase != null && data.daysSinceLastPurchase >= STALE_PURCHASE_DAYS) flags.push("stale evidence");
  const flag = flags.length > 0 ? ` (${flags.join(", ")})` : "";

  if (data.purchaseCount === null) {
    if (data.daysSinceLastPurchase == null) return `Purchase count not on record${flag}`;
    return `Purchase count not on record, ${agePhrase(data.daysSinceLastPurchase)}${flag}`;
  }

  const n = data.purchaseCount;
  const noun = n === 1 ? "purchase" : "purchases";
  const count =
    data.windowDays != null && data.windowDays > 0 ? `${n} ${noun} in the last ${data.windowDays} days` : `${n} ${noun}`;
  if (data.daysSinceLastPurchase == null) {
    return n === 0 ? `${count}${flag}` : `${count}, last purchase date not on record${flag}`;
  }
  return `${count}, ${agePhrase(data.daysSinceLastPurchase)}${flag}`;
}
