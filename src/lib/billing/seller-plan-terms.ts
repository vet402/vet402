// ============================================================
// 売り手枠の固定値（3段・30日・自動更新なし）。
// 入口: sellerPlanRequirements。呼び手: src/lib/billing/seller-plan-core.ts。
// 注意: 段の額だけが Pro と違う。payTo と network は Pro と同じ定数を読む。
// ============================================================
import { paymentRequirements, USDC, type BaseUsdcPaymentRequirements } from "@/lib/x402/base-usdc";

import { PLAN_MAX_TIMEOUT_SEC, PRO_USDC_NETWORK, PRO_USDC_PAY_TO } from "./pro-usdc-plan";

export {
  SELLER_PLAN_TIERS,
  SELLER_PLAN_TIER_29,
  SELLER_PLAN_TIER_99,
  SELLER_PLAN_TIER_299,
  sellerPlanTierForReceipt,
  sellerPlanUsdFromAtomic,
  isSellerPlanPrice,
} from "./seller-plan-tiers";
export type { SellerPlanTierName } from "./seller-plan-tiers";
export const SELLER_PLAN_PERIOD_DAYS = 30;
export const SELLER_PLAN_PATH = "/api/v1/billing/seller-plan";
export const SELLER_PLAN_PROOF_PATH = "/api/v1/billing/seller-plan/proof";
export const SELLER_PLAN_PROOF_CONFIRM_PATH = "/api/v1/billing/seller-plan/proof/confirm";
/** 週の口が売り手枠として数える台帳の route。Pro の route とは分ける。 */
export const SELLER_PLAN_ROUTE = "seller:plan-30d";
export const SELLER_PLAN_WELL_KNOWN_PATH = "/.well-known/vet402-seller-plan";
/** 証明用トークンの寿命。これを過ぎたファイルでは示せない。 */
export const SELLER_PLAN_CHALLENGE_TTL_MS = 30 * 60 * 1000;
export const SELLER_PLAN_ORIGIN = "https://vet402.com";
export const SELLER_PLAN_NETWORK = PRO_USDC_NETWORK;
export const SELLER_PLAN_PAY_TO = PRO_USDC_PAY_TO;

export function sellerPlanRequirements(amountAtomic: string): BaseUsdcPaymentRequirements {
  return paymentRequirements({ amount: amountAtomic, payTo: SELLER_PLAN_PAY_TO, maxTimeoutSeconds: PLAN_MAX_TIMEOUT_SEC });
}

export function sellerPlanAsset(): string {
  return USDC;
}

export function sellerPlanResourceUrl(host: string | null): string {
  if (!host) return `${SELLER_PLAN_ORIGIN}${SELLER_PLAN_PATH}`;
  return `${SELLER_PLAN_ORIGIN}${SELLER_PLAN_PATH}?host=${encodeURIComponent(host)}`;
}

export function sellerPlanWellKnownUrl(host: string): string {
  return `https://${host}${SELLER_PLAN_WELL_KNOWN_PATH}`;
}
