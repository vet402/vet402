// ============================================================
// BILLING_PLANS、BillingPlanId、PaidPlan、webhookLimitFor、watchlistLimitFor、sellerChangeAlertsLimitFor、historyApiAllowed、billingPlanIdFromAuth、ほか 9 個 を export する。
// 入口: BILLING_PLANS、BillingPlanId、PaidPlan、webhookLimitFor、watchlistLimitFor、sellerChangeAlertsLimitFor、historyApiAllowed、billingPlanIdFromAuth、PRO_PLANS、planFromStripePriceId、isStripeConfigured、PREPAID_VALIDITY_DAYS、ほか 5 個。
// ============================================================
import { FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT } from "@/lib/billing/seller-watch-limits";

export const BILLING_PLANS = {
  free: {
    name: "Free",
    monthlyLimit: 3_000,
    // 2026-09-29: 特商法の表示と最終確認画面が同じ数字を引くための数値。priceLabel と一致させる。
    monthlyUsd: 0,
    priceLabel: "$0",
    stripePriceId: null,
    webhookLimit: 1,
    watchlistLimit: 10,
    sellerChangeAlertsLimit: FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT,
    historyApi: false,
  },
  pro: {
    name: "Pro",
    monthlyLimit: 50_000,
    monthlyUsd: 49,
    priceLabel: "$49/mo",
    stripePriceId: () => process.env.STRIPE_PRICE_PRO ?? null,
    webhookLimit: 5,
    watchlistLimit: 50,
    sellerChangeAlertsLimit: 50,
    historyApi: true,
  },
  scale: {
    name: "Scale",
    monthlyLimit: 500_000,
    monthlyUsd: 199,
    priceLabel: "$199/mo",
    stripePriceId: () => process.env.STRIPE_PRICE_SCALE ?? null,
    webhookLimit: 25,
    watchlistLimit: 500,
    // 2026-12-13 特命A（収益の持ち場・オーナー委任）: 仲介者が抱える売り手を見張れるよう 50→500。値段・Stripe の price・x402 の額は変えない。
    sellerChangeAlertsLimit: 500,
    historyApi: true,
  },
} as const;

export type BillingPlanId = keyof typeof BILLING_PLANS;
export type PaidPlan = "pro" | "scale";

export function webhookLimitFor(plan: BillingPlanId): number {
  return BILLING_PLANS[plan].webhookLimit;
}

export function watchlistLimitFor(plan: BillingPlanId): number {
  return BILLING_PLANS[plan].watchlistLimit;
}

/** Seller change alerts (WO-5) are counted separately from the agent/wallet watchlist. */
export function sellerChangeAlertsLimitFor(plan: BillingPlanId): number {
  return BILLING_PLANS[plan].sellerChangeAlertsLimit;
}

export function historyApiAllowed(plan: BillingPlanId): boolean {
  return BILLING_PLANS[plan].historyApi;
}

/** Coerce an API key plan string to a known billing tier (unknown values map to free). */
export function billingPlanIdFromAuth(plan: string): BillingPlanId {
  if (plan === "pro" || plan === "scale") return plan;
  return "free";
}

export const PRO_PLANS = new Set<PaidPlan>(["pro", "scale"]);

/** 価格を替えた後も、前の価格で払い続けている人を読めるようにする（カンマ区切り。無ければ空）。 */
function previousPriceIds(raw: string | undefined): string[] {
  return (raw ?? "").split(",").map((id) => id.trim()).filter(Boolean);
}

export function planFromStripePriceId(priceId: string): PaidPlan | null {
  const matches: PaidPlan[] = [];
  if (priceId === process.env.STRIPE_PRICE_PRO) matches.push("pro");
  if (priceId === process.env.STRIPE_PRICE_SCALE) matches.push("scale");
  if (previousPriceIds(process.env.STRIPE_PRICE_PRO_PREVIOUS).includes(priceId)) matches.push("pro");
  if (previousPriceIds(process.env.STRIPE_PRICE_SCALE_PREVIOUS).includes(priceId)) matches.push("scale");
  if (matches.length !== 1) return null;
  return matches[0]!;
}

// A Stripe key carries its own mode in its prefix. Production selling is gated
// on that mode rather than on the key merely existing, because on 2026-09-01
// production was measured handing customers a `cs_test_...` Checkout URL: a
// page stamped TEST MODE that no real card can pay. Nothing failed — the code
// was right and the environment was wrong, and `Boolean(STRIPE_SECRET_KEY)`
// could not tell the two apart.
//
// Reading a production test key as "not configured" closes the checkout API
// (503) and hides the paid CTA, since both key off this one function. Live keys
// switch selling back on by themselves.
function isProductionRuntime(): boolean {
  return (process.env.VERCEL_ENV ?? process.env.NODE_ENV) === "production";
}

export function isStripeConfigured(): boolean {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return false;
  // Only a recognised test prefix blocks. An unclassifiable key is allowed
  // through: refusing to sell on a key we merely failed to parse would be a
  // self-inflicted outage, and this guards a mix-up with a known shape.
  if (isProductionRuntime() && /^(sk|rk)_test_/.test(key)) return false;
  return true;
}

/** Days a prepaid pack stays usable after purchase (kept within six months). */
export const PREPAID_VALIDITY_DAYS = 180;

/** One-time lookup packs (Stripe `mode: "payment"`). Values feed billing UI, legal pages, and Checkout. */
export const PREPAID_PACKS = {
  pack5: {
    name: "Pack 5",
    usd: 5,
    credits: 2_500,
    validityDays: PREPAID_VALIDITY_DAYS,
    stripePriceId: () => process.env.STRIPE_PRICE_PACK_5 ?? null,
  },
  pack20: {
    name: "Pack 20",
    usd: 20,
    credits: 11_000,
    validityDays: PREPAID_VALIDITY_DAYS,
    stripePriceId: () => process.env.STRIPE_PRICE_PACK_20 ?? null,
  },
} as const;

export type PrepaidPackId = keyof typeof PREPAID_PACKS;

export function prepaidConfigured(): boolean {
  if (!isStripeConfigured()) return false;
  return Boolean(PREPAID_PACKS.pack5.stripePriceId() && PREPAID_PACKS.pack20.stripePriceId());
}

export function packFromStripePriceId(priceId: string): {
  pack: PrepaidPackId;
  credits: number;
  amountUsdCents: number;
} | null {
  if (priceId === process.env.STRIPE_PRICE_PACK_5) {
    return { pack: "pack5", credits: PREPAID_PACKS.pack5.credits, amountUsdCents: 500 };
  }
  if (priceId === process.env.STRIPE_PRICE_PACK_20) {
    return { pack: "pack20", credits: PREPAID_PACKS.pack20.credits, amountUsdCents: 2_000 };
  }
  return null;
}

export function prepaidPackPriceLabel(packId: PrepaidPackId): string {
  return `$${PREPAID_PACKS[packId].usd}`;
}
