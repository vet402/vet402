import { BILLING_PLANS } from "@/lib/billing/plans";
import { FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT } from "@/lib/billing/seller-watch-limits";
import { SITE_URL } from "@/lib/site-url";

/** Returned with plan_upgrade_required when a free key exceeds the seller-watch cap. */
export function freeSellerWatchUpgradeBody(): {
  error: "plan_upgrade_required";
  detail: string;
  upgrade_plan: "pro";
  upgrade_price: string;
  upgrade_url: string;
} {
  const pro = BILLING_PLANS.pro;
  return {
    error: "plan_upgrade_required",
    detail: `Free keys can watch up to ${FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT} seller hosts. ${pro.name} (${pro.priceLabel}) raises the cap to ${pro.sellerChangeAlertsLimit}.`,
    upgrade_plan: "pro",
    upgrade_price: pro.priceLabel,
    upgrade_url: `${SITE_URL}/pricing`,
  };
}