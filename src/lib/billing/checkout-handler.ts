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
import { getAccountById, setAccountStripeIds, updateAccountPlan, type AccountRecord } from "@/lib/db/accounts";
import { ensureOwnerUserId } from "@/lib/db/api-keys";
import { authorizeDashboardRequest } from "@/lib/dashboard/auth";
import { logServerErrorSafe } from "@/lib/util/log-safe";

const checkoutSchema = z.object({
  plan: z.enum(["pro", "scale"]),
});

/** 試験と本番で同じ処理を通すための差し込み口。本番 route は ① proPaymentInFlight を渡す。 */
export type BillingCheckoutDeps = {
  authorize?: typeof authorizeDashboardRequest;
  ownerUserId?: typeof ensureOwnerUserId;
  reader?: () => StripeGuardReader;
  changePlan?: typeof changeSubscriptionPlan;
  loadAccount?: typeof getAccountById;
  /** ① USDC が動いているか（settling・pending・付与前 settled）。読めないときは throw。 */
  proPaymentInFlight: (accountId: string) => Promise<boolean>;
};

function planRefusal(
  account: Pick<AccountRecord, "plan" | "stripeSubscriptionId" | "proUntil">,
  want: PaidPlan,
): NextResponse | null {
  const decision = checkoutPlanDecision({
    plan: account.plan,
    want,
    stripeSubscriptionId: account.stripeSubscriptionId,
    proUntil: account.proUntil,
    now: new Date(),
  });
  if (decision.ok) return null;
  const detail = decision.error === "usdc_term_active" ? { detail: decision.detail } : {};
  return NextResponse.json({ error: decision.error, ...detail }, { status: decision.status });
}

/** 断ると決まった後の片付け。閉じ損ねは closeOpenSubscriptionSessions が記録し、断る答えは変えない。 */
async function closeQuietly(deps: BillingCheckoutDeps, customerId: string, known: string[] = []): Promise<void> {
  try {
    const reader = deps.reader ? deps.reader() : stripeReaderFromClient(getStripe());
    const closed = await closeOpenSubscriptionSessions(reader, customerId, null, known);
    if (closed.complete) logServerErrorSafe("billing_card_and_usdc", new Error(`customer ${customerId}`));
  } catch (error) {
    logServerErrorSafe("billing_checkout_left_open", error);
  }
}

async function usdcInFlightUnreadable(deps: BillingCheckoutDeps, opened: { customerId: string; sessionId: string }): Promise<Response> {
  await closeQuietly(deps, opened.customerId, [opened.sessionId]);
  return NextResponse.json({ error: "stripe_unreadable" }, { status: 503 });
}

export async function handleBillingCheckout(request: NextRequest, deps: BillingCheckoutDeps): Promise<Response> {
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

  const refusal = planRefusal(account, parsed.data.plan);
  if (refusal) {
    // 断る答えは、前に渡した払える画面を残さない。
    if (account.stripeCustomerId) await closeQuietly(deps, account.stripeCustomerId);
    return refusal;
  }

  try {
    // If the account already has an active subscription, change its plan in
    // place rather than starting a second Checkout Session — creating a new
    // subscription here would double-bill the customer while the old one is
    // still running.
    if (account.stripeSubscriptionId) {
      let usdcFlying: boolean;
      try {
        usdcFlying = await deps.proPaymentInFlight(account.id);
      } catch {
        if (account.stripeCustomerId) await closeQuietly(deps, account.stripeCustomerId);
        return NextResponse.json({ error: "stripe_unreadable" }, { status: 503 });
      }
      if (usdcFlying) {
        if (account.stripeCustomerId) await closeQuietly(deps, account.stripeCustomerId);
        return NextResponse.json(
          {
            error: "usdc_payment_in_progress",
            detail: dashboardErrorMessage("usdc_payment_in_progress"),
          },
          { status: 409 },
        );
      }
      const readerForClose = deps.reader ? deps.reader() : stripeReaderFromClient(getStripe());
      if (account.stripeCustomerId) {
        const closed = await closeOpenSubscriptionSessions(
          readerForClose,
          account.stripeCustomerId,
          null,
          [],
          [account.stripeSubscriptionId],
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
      onCustomerCreated: (stripeCustomerId) => setAccountStripeIds(account.id, { stripeCustomerId }),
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

    let usdcFlying: boolean;
    try {
      usdcFlying = await deps.proPaymentInFlight(account.id);
    } catch {
      return usdcInFlightUnreadable(deps, opened);
    }
    if (usdcFlying) {
      await closeQuietly(deps, opened.customerId, [opened.sessionId]);
      return NextResponse.json(
        {
          error: "usdc_payment_in_progress",
          detail: dashboardErrorMessage("usdc_payment_in_progress"),
        },
        { status: 409 },
      );
    }

    // 画面を作る間に USDC の期間が付いたかもしれない。渡す直前に読み直し、付いていれば閉じて断る。
    let after: Awaited<ReturnType<typeof getAccountById>>;
    try {
      after = await (deps.loadAccount ?? getAccountById)(userId);
    } catch {
      return usdcInFlightUnreadable(deps, opened);
    }
    const lateRefusal = after
      ? planRefusal(after, parsed.data.plan)
      : NextResponse.json({ error: "account_not_found" }, { status: 404 });
    if (lateRefusal) {
      await closeQuietly(deps, opened.customerId, [opened.sessionId]);
      return lateRefusal;
    }

    let session: { status: string | null; url: string | null };
    try {
      session = await reader.checkout.sessions.retrieve(opened.sessionId);
    } catch {
      return usdcInFlightUnreadable(deps, opened);
    }
    if (session.status === "open" && session.url) {
      return NextResponse.json({ url: session.url });
    }
    await closeQuietly(deps, opened.customerId, [opened.sessionId]);
    return NextResponse.json(
      {
        error: "checkout_changed_try_again",
        detail: dashboardErrorMessage("checkout_changed_try_again"),
      },
      { status: 409 },
    );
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
