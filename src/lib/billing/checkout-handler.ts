// ============================================================
// POST /api/billing/checkout の中身。契約が2本にならないよう、Stripe の一覧を読んでから支払い画面を渡す。
// route.ts は HTTP の口だけを export できるので、差し込み口はここに置く。
// ============================================================
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { changeSubscriptionPlan, getStripe, SubscriptionNotChangeableError } from "@/lib/billing/stripe";
import {
  closeOpenSubscriptionSessions,
  openSubscriptionCheckout,
  StripeGuardUnreadableError,
  stripeReaderFromClient,
  type StripeGuardReader,
} from "@/lib/billing/subscription-guard";
import { dashboardErrorMessage } from "@/lib/dashboard/errors";
import { isStripeConfigured, type PaidPlan } from "@/lib/billing/plans";
import { checkoutDisposition } from "@/lib/billing/subscription-status";
import { checkoutPlanDecision } from "@/lib/billing/pro-usdc-plan";
import { getAccountById, setAccountStripeIds, updateAccountPlan } from "@/lib/db/accounts";
import { ensureOwnerUserId } from "@/lib/db/api-keys";
import { authorizeDashboardRequest } from "@/lib/dashboard/auth";
import { logServerErrorSafe } from "@/lib/util/log-safe";

const checkoutSchema = z.object({
  plan: z.enum(["pro", "scale"]),
});

/** 試験と本番で同じ処理を通すための差し込み口。route.ts は何も渡さない。 */
export type BillingCheckoutDeps = {
  authorize?: typeof authorizeDashboardRequest;
  ownerUserId?: typeof ensureOwnerUserId;
  reader?: () => StripeGuardReader;
  changePlan?: typeof changeSubscriptionPlan;
  loadAccount?: typeof getAccountById;
};

export async function handleBillingCheckout(request: NextRequest, deps: BillingCheckoutDeps = {}): Promise<Response> {
  const auth = await (deps.authorize ?? authorizeDashboardRequest)(request);
  if (!auth.ok) return auth.error;

  if (!isStripeConfigured()) {
    return NextResponse.json({ error: "billing_not_configured" }, { status: 503 });
  }

  const body = await request.json().catch(() => null);
  const parsed = checkoutSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }

  const userId = await (deps.ownerUserId ?? ensureOwnerUserId)(auth.ctx.apiKeyId);
  const account = await (deps.loadAccount ?? getAccountById)(userId);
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
      const readerForClose = deps.reader ? deps.reader() : stripeReaderFromClient(getStripe());
      if (account.stripeCustomerId) {
        const closed = await closeOpenSubscriptionSessions(
          readerForClose,
          account.stripeCustomerId,
          null,
        );
        if (closed.complete) {
          return NextResponse.json(
            {
              error: "subscription_payment_pending",
              detail: dashboardErrorMessage("subscription_payment_pending"),
            },
            { status: 409 },
          );
        }
        if (closed.unreadable) {
          return NextResponse.json({ error: "stripe_unreadable" }, { status: 503 });
        }
      }
      try {
        await (deps.changePlan ?? changeSubscriptionPlan)({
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

    const reader = deps.reader ? deps.reader() : stripeReaderFromClient(getStripe());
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
