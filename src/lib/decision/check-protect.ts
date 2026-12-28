// check の答えの最後に通す、Protect の加味（2026-12-28）。check（MCP・REST）と検索の候補が同じ関数を同じ引数で通る。
// 入口: withProtectEvidence。スイッチ（PROTECT_RANKING_BLEND_ENABLED）が切なら、判定はそのまま返る。
import type { Recommendation } from "@/lib/decision/rules";

export type CheckedDelivery = { delivered: number; paid_attempts: number; result_unseen: number };

/** 手で止めた相手（operator_blacklist）には加味を通さない。その時は null。 */
export async function withProtectEvidence(input: {
  canonicalUrl: string;
  recommendation: Recommendation;
  reason_codes: readonly string[];
  delivery: CheckedDelivery;
}) {
  if (input.reason_codes.includes("operator_blacklist")) return null;
  const { adjustRecommendationWithProtect } = await import("@/lib/protect/request-evidence");
  return adjustRecommendationWithProtect({
    canonicalUrl: input.canonicalUrl,
    recommendation: input.recommendation,
    reason_codes: input.reason_codes,
    vet402Delivered30d: input.delivery.delivered,
    vet402PaidAttempts30d: input.delivery.paid_attempts,
    vet402ResultUnseen30d: input.delivery.result_unseen,
  });
}
