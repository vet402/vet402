/** P2-3 seller_attestation.v1 — feature knobs (read every request). */

function envBool(name: string, defaultValue: boolean): boolean {
  const v = (process.env[name] ?? "").trim().toLowerCase();
  if (!v) return defaultValue;
  if (v === "false" || v === "0" || v === "off" || v === "no") return false;
  if (v === "true" || v === "1" || v === "on" || v === "yes") return true;
  return defaultValue;
}

/** When false, GET /api/v1/seller-attestation and MCP seller_attestation stay off (503). Default off (main-compatible MCP shape). */
export function sellerAttestationApiEnabled(): boolean {
  return envBool("SELLER_ATTESTATION_API_ENABLED", false);
}

/** TTL for signature_envelope.expires_at (max 7 days on the public API). Paid frequency flag may shorten cadence only. */
export function sellerAttestationTtlSeconds(): number {
  if (sellerAttestationPaidPlanFrequencyEnabled()) return 24 * 60 * 60;
  return SELLER_ATTESTATION_TTL_SECONDS;
}

/**
 * When true, paid seller plans may shorten attestation refresh cadence only (spec neutrality: never judgment).
 * Default off so paid flags do not affect production until explicitly enabled.
 */
export function sellerAttestationPaidPlanFrequencyEnabled(): boolean {
  return envBool("SELLER_ATTESTATION_PAID_PLAN_FREQUENCY_ENABLED", false);
}

export const SELLER_ATTESTATION_TTL_SECONDS = 7 * 24 * 60 * 60;
export const SELLER_ATTESTATION_PERIOD_DAYS = 30;