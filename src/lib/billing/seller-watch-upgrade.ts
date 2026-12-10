import { BILLING_PLANS } from "@/lib/billing/plans";
import { PRO_USDC_NETWORK, PRO_USDC_PATH, PRO_USDC_PAY_TO, PRO_USDC_PRICE_ATOMIC } from "@/lib/billing/pro-usdc-plan";
import { FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT } from "@/lib/billing/seller-watch-limits";
import { SITE_URL } from "@/lib/site-url";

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
  return {
    error: "plan_upgrade_required",
    detail: `Free keys can watch up to ${FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT} seller hosts. ${pro.name} (${pro.priceLabel}) raises the cap to ${pro.sellerChangeAlertsLimit}. Pay 49 USDC once on Base at ${PRO_USDC_PATH} (network ${PRO_USDC_NETWORK}, amount ${PRO_USDC_PRICE_ATOMIC}, payTo ${PRO_USDC_PAY_TO}).`,
    upgrade_plan: "pro",
    upgrade_price: pro.priceLabel,
    upgrade_url: `${SITE_URL}/pricing`,
    x402_url: PRO_USDC_PATH,
    x402_network: PRO_USDC_NETWORK,
    x402_asset: "USDC",
    x402_amount: PRO_USDC_PRICE_ATOMIC,
    x402_pay_to: PRO_USDC_PAY_TO,
  };
}