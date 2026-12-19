/** Funnel flags for trust layer Phase 1 (spec v2.2). Payment paths stay off until explicitly enabled. */

function envBool(name: string, defaultValue: boolean): boolean {
  const v = (process.env[name] ?? "").trim().toLowerCase();
  if (!v) return defaultValue;
  if (v === "false" || v === "0" || v === "off" || v === "no") return false;
  if (v === "true" || v === "1" || v === "on" || v === "yes") return true;
  return defaultValue;
}

/** When false (default), next_action never recommends call_sdk_protect_pay; existing x402 flows are unchanged. */
export function protectPayFunnelEnabled(): boolean {
  return envBool("VET402_PROTECT_PAY_FUNNEL_ENABLED", false);
}