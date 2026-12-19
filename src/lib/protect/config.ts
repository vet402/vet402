/** Protect ranking blend knobs (read every request; spec D-1 / P1a). */

function envBool(name: string, defaultValue: boolean): boolean {
  const v = (process.env[name] ?? "").trim().toLowerCase();
  if (!v) return defaultValue;
  if (v === "false" || v === "0" || v === "off" || v === "no") return false;
  if (v === "true" || v === "1" || v === "on" || v === "yes") return true;
  return defaultValue;
}

function envFloat(name: string, defaultValue: number): number {
  const raw = (process.env[name] ?? "").trim();
  if (!raw) return defaultValue;
  const n = Number(raw);
  return Number.isFinite(n) ? n : defaultValue;
}

export function protectRankingBlendEnabled(): boolean {
  return envBool("PROTECT_RANKING_BLEND_ENABLED", false);
}

/** P1b rollout: MCP get_agent_trust_profile and GET /api/v1/agent-trust (default off). */
export function agentTrustProfileEnabled(): boolean {
  return envBool("AGENT_TRUST_PROFILE_ENABLED", false);
}

export function protectBlendWpMax(): number {
  return envFloat("PROTECT_BLEND_WP_MAX", 0.5);
}

/** P1-3: expose protect block + next_action on safe_pay_plan (default off; legacy JSON byte-stable). */
export function safePayPlanProtectEnabled(): boolean {
  return envBool("SAFE_PAY_PLAN_PROTECT_ENABLED", false);
}

/** P1-3 S6 session_uneconomic when false (operator kill-switch; default on). */
export function protectLiteSessionEconomicOk(): boolean {
  return envBool("PROTECT_LITE_SESSION_ECONOMIC", true);
}

/** P2-1 declaration.v2 bridge ingest and evaluate (default off; does not affect payments). */
export function protectDeclarationV2Enabled(): boolean {
  return envBool("PROTECT_DECLARATION_V2_ENABLED", false);
}

/** P3-2 AgreedTerms verification (MCP + protect-bridge evaluate; default off). */
export function protectAgreedTermsEnabled(): boolean {
  return envBool("PROTECT_AGREED_TERMS_ENABLED", false);
}
