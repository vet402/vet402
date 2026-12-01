/** 公開応答に載せる判定規則の版（decide.ts と同じ時刻基準）。 */
import { publishedDecisionRulesVersion } from "./rules-text";

export function publicRulesVersion(at: Date = new Date()): string {
  return publishedDecisionRulesVersion(at);
}

/** @deprecated Prefer publicRulesVersion(at) so answers match the Integrity 1.3 effective date. */
export const PUBLIC_RULES_VERSION = publicRulesVersion();