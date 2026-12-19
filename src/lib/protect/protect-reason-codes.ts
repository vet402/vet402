/** Public safe_pay_plan / protect.reason_code list. Spec §3.3(e) eight values plus decision-table SPEC_GAP values. */

export const SAFE_PAY_PROTECT_REASON_CODES = [
  "eligible",
  "seller_not_registered",
  "warn_use_escrow",
  "warn_unprotected",
  "score_blocked",
  "session_uneconomic",
  "below_single_min",
  "above_lite_max",
  "bridge_unavailable",
  "amount_unknown",
  "amount_unverified",
  "not_in_catalog",
  "recommendation_unavailable",
  "invalid_amount_usd",
  "live_quote_unavailable",
] as const;

export type SafePayProtectReasonCode = (typeof SAFE_PAY_PROTECT_REASON_CODES)[number];
