/**
 * Judgment paths for seller attestation must not take paid-plan or priority inputs (spec §4.3).
 * CI imports this list to ensure seller-plan modules stay out of evidence aggregation.
 */
export const SELLER_ATTESTATION_JUDGMENT_MODULES = [
  "@/lib/protect/evidence",
  "@/lib/protect/outcome-report",
  "@/lib/find/rank",
] as const;

export const SELLER_ATTESTATION_NEUTRALITY_POLICY_VERSION = "v1-frequency-only" as const;