import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  changeSubscriptionPlan,
  createBillingPortalSession,
  getStripe,
  SubscriptionNotChangeableError,
} from "@/lib/billing/stripe";
import {
  openSubscriptionCheckout,
  StripeGuardUnreadableError,
  stripeReaderFromClient,
  type StripeGuardReader,
} from "@/lib/billing/subscription-guard";
import {
  BILLING_PLANS,
  isStripeConfigured,
  planFromStripePriceId,
  prepaidConfigured,
  type PaidPlan,
} from "@/lib/billing/plans";
import { getPrepaidSummary } from "@/lib/db/prepaid";
import {
  checkoutDisposition,
  resolveAccountPlanFromStripe,
} from "@/lib/billing/subscription-status";
import { checkoutPlanDecision, effectivePlanForKey } from "@/lib/billing/pro-usdc-plan";
import { getAccountById, setAccountStripeIds, updateAccountPlan } from "@/lib/db/accounts";
import { ensureOwnerUserId } from "@/lib/db/api-keys";
import { authorizeDashboardRequest } from "@/lib/dashboard/auth";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

const checkoutSchema = z.object({
  plan: z.enum(["pro", "scale"]),
});

type CheckoutRouteTestDeps = {
  userId: string;
  reader?: StripeGuardReader;
} | null;

let checkoutRouteTestDeps: CheckoutRouteTestDeps = null;

export function __setBillingCheckoutRouteForTests(deps: CheckoutRouteTestDeps): void {
  checkoutRouteTestDeps = deps;
}

export async function POST(request: NextRequest) {
  const auth = checkoutRouteTestDeps
    ? ({ ok: true as const, ctx: { apiKeyId: "billing-once-test", plan: "free" as const } })
    : await authorizeDashboardRequest(request);
  if (!auth.ok) return auth.error;

  if (!isStripeConfigured()) {
    return NextResponse.json({ error: "billing_not_configured" }, { status: 503 });
  }

  const body = await request.json().catch(() => null);
  const parsed = checkoutSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }

  const userId = checkoutRouteTestDeps
    ? checkoutRouteTestDeps.userId
    : await ensureOwnerUserId(auth.ctx.apiKeyId);
  const account = await getAccountById(userId);
  if (!account) {
    return NextResponse.json({ error: "account_not_found" }, { status: 404 });
  }

  const decision = checkoutPlanDecision({
    plan: account.plan,
    want: parsed.data.plan,
    stripeSubscriptionId: account.stripeSubscriptionId,
    proUntil: account.proUntil,
    now: new Date(),
  });
  if (!decision.ok) {
    if (decision.error === "usdc_term_active") {
      return NextResponse.json({ error: decision.error, detail: decision.detail }, { status: decision.status });
    }
    return NextResponse.json({ error: decision.error }, { status: decision.status });
  }

  try {
    // If the account already has an active subscription, change its plan in
    // place rather than starting a second Checkout Session — creating a new
    // subscription here would double-bill the customer while the old one is
    // still running.
    if (account.stripeSubscriptionId) {
      try {
        await changeSubscriptionPlan({
          subscriptionId: account.stripeSubscriptionId,
          plan: parsed.data.plan as PaidPlan,
        });

        // Reflect the new plan immediately for a snappy UI; the
        // customer.subscription.updated webhook will re-confirm the same
        // plan once Stripe finishes processing the change, so both paths
        // converge on the same state.
        await updateAccountPlan(account.id, parsed.data.plan);

        return NextResponse.json({ updated: true });
      } catch (error) {
        if (!(error instanceof SubscriptionNotChangeableError)) {
          throw error;
        }
        // past_due / unpaid / incomplete still exist on Stripe. A new
        // Checkout Session would be a second subscription. Canceled ones
        // may start fresh.
        if (checkoutDisposition(error.stripeStatus) !== "new_checkout") {
          return NextResponse.json({ error: "update_payment_method" }, { status: 409 });
        }
      }
    }

    const reader =
      checkoutRouteTestDeps?.reader ?? stripeReaderFromClient(getStripe());
    const opened = await openSubscriptionCheckout({
      reader,
      accountId: account.id,
      email: account.email,
      plan: parsed.data.plan as PaidPlan,
      customerId: account.stripeCustomerId,
      storedSubscriptionId: account.stripeSubscriptionId,
    });
    if (!opened.ok) {
      if (
        opened.error === "subscription_payment_pending" ||
        opened.error === "checkout_changed_try_again"
      ) {
        return NextResponse.json(
          { error: opened.error, detail: opened.detail },
          { status: opened.status },
        );
      }
      return NextResponse.json({ error: opened.error }, { status: opened.status });
    }

    if (!account.stripeCustomerId) {
      await setAccountStripeIds(account.id, { stripeCustomerId: opened.customerId });
    }

    return NextResponse.json({ url: opened.url });
  } catch (error) {
    if (error instanceof StripeGuardUnreadableError) {
      return NextResponse.json({ error: "stripe_unreadable" }, { status: 503 });
    }
    // 2026-08-15 audit: this used to return `error.message` verbatim. Whatever
    // threw here is Stripe's SDK or the database, and their messages carry
    // internals (price/customer ids, SQL text, host names) that a customer has
    // no reason to see and an attacker can farm by forcing failures. Log the
    // detail server-side, answer with the same fixed code the sibling handler
    // below already uses.
    logServerErrorSafe("billing_checkout", error);
    return NextResponse.json({ error: "checkout_failed" }, { status: 500 });
  }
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
