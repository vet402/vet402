import { NextRequest, NextResponse } from "next/server";
import { handleBillingCheckout } from "@/lib/billing/checkout-handler";
import { getDb } from "@/lib/db/client";
import { createPgPaymentStore, proUsdcSchemaReady } from "@/lib/payments/core/store-pg";
import { createBillingPortalSession, getStripe } from "@/lib/billing/stripe";
import { BILLING_PLANS, isStripeConfigured, planFromStripePriceId, prepaidConfigured } from "@/lib/billing/plans";
import { getPrepaidSummary } from "@/lib/db/prepaid";
import { checkoutDisposition, resolveAccountPlanFromStripe } from "@/lib/billing/subscription-status";
import { effectivePlanForKey } from "@/lib/billing/pro-usdc-plan";
import { getAccountById } from "@/lib/db/accounts";
import { ensureOwnerUserId } from "@/lib/db/api-keys";
import { authorizeDashboardRequest } from "@/lib/dashboard/auth";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

export async function POST(request: NextRequest) {
  return handleBillingCheckout(request, {
    proPaymentInFlight: async (accountId) => {
      const db = getDb();
      if (!db) throw new Error("pro_usdc_unreadable");
      if (!(await proUsdcSchemaReady(db))) throw new Error("pro_usdc_unreadable");
      return createPgPaymentStore(db).proPaymentInFlight(accountId);
    },
  });
}

export async function GET(request: NextRequest) {
  const auth = await authorizeDashboardRequest(request);
  if (!auth.ok) return auth.error;

  const userId = await ensureOwnerUserId(auth.ctx.apiKeyId);
  const account = await getAccountById(userId);

  const action = request.nextUrl.searchParams.get("action");

  if (action === "portal") {
    if (!isStripeConfigured() || !account?.stripeCustomerId) {
      return NextResponse.json({ error: "billing_not_configured" }, { status: 503 });
    }

    try {
      const url = await createBillingPortalSession(account.stripeCustomerId);
      return NextResponse.json({ url });
    } catch {
      return NextResponse.json({ error: "portal_failed" }, { status: 500 });
    }
  }

  let billingHealth: "ok" | "past_due" | "canceled" | null = null;
  let canChangePlan = true;
  if (isStripeConfigured() && account?.stripeSubscriptionId) {
    try {
      const subscription = await getStripe().subscriptions.retrieve(account.stripeSubscriptionId);
      const priceId = subscription.items.data[0]?.price.id;
      billingHealth = resolveAccountPlanFromStripe({
        stripeStatus: subscription.status,
        pricePlan: priceId ? planFromStripePriceId(priceId) : null,
      }).health;
      canChangePlan = checkoutDisposition(subscription.status) !== "use_portal";
    } catch (error) {
      logServerErrorSafe("billing_status", error);
      canChangePlan = false;
    }
  }

  const prepaid = prepaidConfigured()
    ? await getPrepaidSummary(userId)
    : { enabled: false as const, remaining: 0, nextExpiry: null as string | null };

  return NextResponse.json({
    plan: account
      ? effectivePlanForKey({
          keyPlan: account.plan,
          proUntil: account.proUntil,
          stripeSubscriptionId: account.stripeSubscriptionId,
          now: new Date(),
        })
      : auth.ctx.plan,
    email: account?.email ?? null,
    stripeConfigured: isStripeConfigured(),
    billingHealth,
    canChangePlan,
    plans: BILLING_PLANS,
    prepaid,
  });
}
const __disallowed = exportDisallowedMethodHandlers(["GET", "POST"]);
export const { PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
