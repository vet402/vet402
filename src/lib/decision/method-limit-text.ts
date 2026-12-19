// ============================================================
// 方法の限界の文（Integrity 1.3 の前後）。
// 入口: methodLimitText。呼び手: decision/rules-text.ts、integrity/integrity-copy.ts。
// 注意: integrity-copy を import しない（rules-text との循環を切るため）。発効は integrity13Active と同じ integrity13ActiveAt。
// ============================================================
import { INTEGRITY_1_3_RELEASE, integrity13ActiveAt, type Integrity13Release } from "./rules-version";

/** 方法の限界（/docs/api・openapi の説明に同じ文を置く）。Integrity 1.3 より前。 */
export const METHOD_LIMIT_TEXT_LEGACY =
  "Limit of the method: vet402 buys with a fixed, published User-Agent, so a seller could answer vet402 differently from other buyers; other buyers' settlements show that they paid, not that they received, so the decision cannot detect this.";

/** 方法の限界（Integrity 1.3 以降）。 */
export const METHOD_LIMIT_TEXT_1_3 =
  "Limit of the method: most purchases use a fixed, published User-Agent and listed wallets. The share made from unlisted wallets is small, so a seller that answers vet402 differently can still go unseen for a while. Other buyers' settlements show that they paid. They do not show what those buyers received.";

export function methodLimitText(
  at: Date = new Date(),
  release: Integrity13Release | null = INTEGRITY_1_3_RELEASE,
): string {
  return integrity13ActiveAt(at, release) ? METHOD_LIMIT_TEXT_1_3 : METHOD_LIMIT_TEXT_LEGACY;
}
