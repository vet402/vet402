// ============================================================
// 売り手枠の頁の言葉（値段の一行と、受取の区分）。何も読まない。
// 入口: sellerPlanPriceLabel・sellerPlanBracketLabel。呼び手: SellerPlanLine・/sellers/plan・seller-plan-core（402 の本文）。
// 注意: 値段は「Seller plan: N USDC for 30 days」で1回だけ書く（2026-12-16「tier N at N USDC」をやめた）。
// ============================================================
import type { SellerPlanTierName } from "@/lib/billing/seller-plan-tiers";

/** 段ごとの、直近30日の受取の区分（/sellers/plan の表と同じ言葉）。 */
export const SELLER_PLAN_BRACKET_LABEL: Readonly<Record<SellerPlanTierName, string>> = {
  "29": "Under $500, including nothing counted",
  "99": "$500 and under $5,000",
  "299": "$5,000 or more",
};

/** 区分の言葉。頁と公開の 402（sellerPlan.receivedBracket）が同じこの関数から作る。 */
export function sellerPlanBracketLabel(tier: SellerPlanTierName): string {
  return SELLER_PLAN_BRACKET_LABEL[tier];
}

export function sellerPlanPriceLabel(usd: string): string {
  return `Seller plan: ${usd} USDC for 30 days`;
}
