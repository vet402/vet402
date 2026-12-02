/** 公開応答に載せる判定規則の版（decide.ts と同じ時刻基準）。 */
import { rulesVersionAt } from "./rules-version";

export function publicRulesVersion(at: Date = new Date()): string {
  return rulesVersionAt(at);
}