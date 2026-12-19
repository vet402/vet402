// ============================================================
// planUpgradeRequiredBody、freeSellerWatchUpgradeBody を export する。
// 入口: planUpgradeRequiredBody、freeSellerWatchUpgradeBody。
// ============================================================
import { BILLING_PLANS } from "@/lib/billing/plans";
import { proUsdcClientCapNote } from "@/lib/billing/pro-usdc-copy";
import { proUsdcPayFields } from "@/lib/billing/pro-usdc-plan";
import { FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT } from "@/lib/billing/seller-watch-limits";
import { SITE_URL } from "@/lib/site-url";

/** plan_upgrade_required plus the USDC payment fields, from the Pro constants. */
export function planUpgradeRequiredBody(): {
  error: "plan_upgrade_required";
  x402_url: string;
  x402_network: string;
  x402_amount: string;
  x402_pay_to: string;
} {
  return { error: "plan_upgrade_required", ...proUsdcPayFields() };
}

/** Returned with plan_upgrade_required when a free key exceeds the seller-watch cap. */
export function freeSellerWatchUpgradeBody(): {
  error: "plan_upgrade_required";
  detail: string;
  upgrade_plan: "pro";
  upgrade_price: string;
  upgrade_url: string;
  x402_url: string;
  x402_network: string;
  x402_asset: "USDC";
  x402_amount: string;
  x402_pay_to: string;
} {
  const pro = BILLING_PLANS.pro;
  const pay = proUsdcPayFields();
  return {
    error: "plan_upgrade_required",
    detail: `Free keys can watch up to ${FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT} seller hosts. ${pro.name} (${pro.priceLabel}) raises the cap to ${pro.sellerChangeAlertsLimit}. Pay 49 USDC once on Base at ${pay.x402_url} (network ${pay.x402_network}, amount ${pay.x402_amount}, payTo ${pay.x402_pay_to}). ${proUsdcClientCapNote()}`,
    upgrade_plan: "pro",
    upgrade_price: pro.priceLabel,
    upgrade_url: `${SITE_URL}/pricing`,
    x402_url: pay.x402_url,
    x402_network: pay.x402_network,
    x402_asset: "USDC",
    x402_amount: pay.x402_amount,
    x402_pay_to: pay.x402_pay_to,
  };
}