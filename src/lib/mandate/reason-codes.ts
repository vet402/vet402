/** Public verify_mandate reason_code list. Implementation, JSON Schema, and OpenAPI share this definition. */
export const VERIFY_MANDATE_REASON_CODES = [
  "mandate_valid",
  "mandate_expired",
  "mandate_revoked",
  "mandate_signature_invalid",
  "mandate_budget_exceeded",
  "mandate_origin_disallowed",
  "mandate_zk_proof_invalid",
  "revocation_check_unavailable",
  // SPEC_GAP: spec_v2.2.md §4.4 lines 880-891 list none of the codes below.
  "mandate_budget_unverified",
  "mandate_nonce_reused",
  "mandate_nonce_check_unavailable",
  "mandate_not_yet_valid",
  "mandate_datetime_invalid",
] as const;

export type VerifyMandateReasonCode = (typeof VERIFY_MANDATE_REASON_CODES)[number];

export function isVerifyMandateReasonCode(value: string): value is VerifyMandateReasonCode {
  return (VERIFY_MANDATE_REASON_CODES as readonly string[]).includes(value);
}
