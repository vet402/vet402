/**
 * Words next to a verdict: how many signed purchases are in the window, and how
 * many days since the last signed one. Display only. recommendation and
 * rules_version do not read this.
 *
 * The count is delivery.paid_attempts (signed rows in the window). The check
 * document has no all-time purchase total. The age is evidence_age.last_paid_test_at
 * (all-history last signed attempt) minus as_of. delivery.last_attempt_at is any
 * status, so it is not a purchase date. The stale flag uses
 * evidence_age.days_since_last_delivery (last delivered purchase), same as l1_stale.
 */

import { L1_FRESH_DAYS } from "@/lib/decision/rules";

/** Thin evidence when the last signed purchase is at least this many days old (display only). */
export const THIN_PURCHASE_DAYS = 14;

/** Stale label uses the same window as l1_stale in the decision rules. */
export const STALE_PURCHASE_DAYS = L1_FRESH_DAYS;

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
  /** Days since the last signed purchase (last_paid_test_at). Null when that timestamp is absent. */
  daysSinceLastPurchase: number | null;
  /** Days since the last delivered purchase (evidence_age.days_since_last_delivery). Null when absent. */
  daysSinceLastDelivery?: number | null;
  /** The window the count belongs to. Null when the response names no window. */
  windowDays: number | null;
};

function agePhrase(days: number): string {
  const whole = Math.floor(days);
  if (whole === 0) return "last purchase less than a day ago";
  return `last purchase ${whole} ${whole === 1 ? "day" : "days"} ago`;
}

function countPhrase(n: number, windowDays: number | null): string {
  const noun = n === 1 ? "paid check" : "paid checks";
  if (windowDays != null && windowDays > 0) return `${n} ${noun} in ${windowDays} days`;
  return `${n} ${noun}`;
}

/**
 * Thin when the window holds at most one signed purchase and the all-history
 * last signed purchase is missing or at least 14 days old.
 * A last signed purchase older than the window is not thin: the window count
 * being 0 or 1 does not erase that purchase. Stale is separate (STALE_PURCHASE_DAYS).
 */
export function thinPurchaseEvidence(data: PurchaseEvidenceInput): boolean {
  const n = data.purchaseCount;
  if (n === null || n > 1) return false;
  const days = data.daysSinceLastPurchase;
  const windowDays = data.windowDays;
  if (days != null && windowDays != null && windowDays > 0 && days > windowDays) return false;
  if (days == null) return true;
  return days >= THIN_PURCHASE_DAYS;
}

/** Same threshold as l1_stale in decidePayer (strictly older than fresh_days). */
export function stalePurchaseEvidence(data: PurchaseEvidenceInput): boolean {
  const days = data.daysSinceLastDelivery ?? null;
  if (days === null) return false;
  return days > STALE_PURCHASE_DAYS;
}

/** One line for the verdict. The count names the window. The age is signed purchases only. */
export function purchaseEvidenceLine(data: PurchaseEvidenceInput): string {
  const flags: string[] = [];
  if (thinPurchaseEvidence(data)) flags.push("thin evidence");
  // The age before the brackets is the last signed purchase. This flag is about the last delivery, so it names its own age.
  if (stalePurchaseEvidence(data)) flags.push(`stale evidence, last delivery ${Math.floor(data.daysSinceLastDelivery!)} days ago`);
  const flag = flags.length > 0 ? ` (${flags.join(", ")})` : "";
  const age = data.daysSinceLastPurchase == null ? "no signed purchase on record" : agePhrase(data.daysSinceLastPurchase);

  if (data.purchaseCount === null) {
    if (data.daysSinceLastPurchase == null) return `Paid check count not on record${flag}`;
    return `Paid check count not on record, ${age}${flag}`;
  }

  return `${countPhrase(data.purchaseCount, data.windowDays)}, ${age}${flag}`;
}
