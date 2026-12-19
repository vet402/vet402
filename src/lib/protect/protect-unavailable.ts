/** E_PROTECT_UNAVAILABLE (spec P1-3 §3.3(d)). Vet402-local code; not in frozen Protect types 2.0.0. */

export const E_PROTECT_UNAVAILABLE = "E_PROTECT_UNAVAILABLE" as const;

export const PROTECT_UNAVAILABLE_MESSAGE =
  "vet402 Protect is not available for this seller or order under the current plan." as const;

export type ProtectUnavailableReasonCode =
  | "seller_not_registered"
  | "warn_unprotected"
  | "score_blocked"
  | "session_uneconomic"
  | "below_single_min"
  | "above_lite_max"
  | "bridge_unavailable"
  | "amount_unverified"
  | "not_in_catalog"
  | "recommendation_unavailable";

const RETRYABLE: ReadonlySet<ProtectUnavailableReasonCode> = new Set([
  "session_uneconomic",
  "bridge_unavailable",
  "amount_unverified",
]);

export type ProtectUnavailableBody = {
  code: typeof E_PROTECT_UNAVAILABLE;
  message: typeof PROTECT_UNAVAILABLE_MESSAGE;
  reason_code: ProtectUnavailableReasonCode;
  retryable: boolean;
  retry_after_seconds: number | null;
};

export function protectUnavailableBody(reason_code: ProtectUnavailableReasonCode): ProtectUnavailableBody {
  const retryable = RETRYABLE.has(reason_code);
  return {
    code: E_PROTECT_UNAVAILABLE,
    message: PROTECT_UNAVAILABLE_MESSAGE,
    reason_code,
    retryable,
    retry_after_seconds: retryable ? 30 : null,
  };
}

/** Fail-closed: unknown reason strings are non-retryable (spec P1-3 §3.3(d)). */
export function protectUnavailableRetryable(reason_code: string): boolean {
  if (
    reason_code === "session_uneconomic" ||
    reason_code === "bridge_unavailable" ||
    reason_code === "amount_unverified"
  ) {
    return true;
  }
  return false;
}