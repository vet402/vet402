/** P3-1 mandate.v1 / verify_mandate — feature knobs (read every request). */

function envBool(name: string, defaultValue: boolean): boolean {
  const v = (process.env[name] ?? "").trim().toLowerCase();
  if (!v) return defaultValue;
  if (v === "false" || v === "0" || v === "off" || v === "no") return false;
  if (v === "true" || v === "1" || v === "on" || v === "yes") return true;
  return defaultValue;
}

/** When false, MCP verify_mandate stays off tools/list (default off, non-breaking). */
export function mandateVerifyEnabled(): boolean {
  return envBool("MANDATE_VERIFY_ENABLED", false);
}

/** Revocation list cache TTL cap (seconds). Spec: ≤ 60. */
export const MANDATE_REVOCATION_CACHE_TTL_SECONDS = 60;