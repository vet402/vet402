import { NextRequest, NextResponse } from "next/server";
import Stripe from "stripe";
import { applyPrepaidCheckoutSession, PrepaidGrantError } from "@/lib/billing/prepaid-webhook";
import {
  StripeGuardUnreadableError,
  stripeReaderFromClient,
  syncAccountBillingFromStripe,
} from "@/lib/billing/subscription-guard";
import { getStripe } from "@/lib/billing/stripe";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import {
  getAccountById,
  getAccountByStripeCustomerId,
  setAccountStripeIds,
  updateAccountPlan,
} from "@/lib/db/accounts";

export const runtime = "nodejs";

/** 払われたのに付けられない時は、記録して 500 を返す。Stripe は数日のあいだ送り直すので、設定を直せば付く。 */
async function grantPrepaid(session: Stripe.Checkout.Session): Promise<NextResponse | null> {
  try {
    await applyPrepaidCheckoutSession(session);
    return null;
  } catch (error) {
    if (!(error instanceof PrepaidGrantError)) throw error;
    logServerErrorSafe("prepaid_webhook_not_granted", error);
    return NextResponse.json({ error: "prepaid_not_granted" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "webhook_not_configured" }, { status: 503 });
  }

  const body = await request.text();
  const signature = request.headers.get("stripe-signature");
  if (!signature) {
    return NextResponse.json({ error: "missing_signature" }, { status: 400 });
  }

  let event: Stripe.Event;

  try {
    // Verify before constructing a Stripe client. Missing STRIPE_SECRET_KEY
    // must not 500 a signature check — constructEvent is a pure HMAC.
    event = Stripe.webhooks.constructEvent(body, signature, secret);
  } catch {
    return NextResponse.json({ error: "invalid_signature" }, { status: 400 });
  }

  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object as Stripe.Checkout.Session;
      if (session.mode === "payment") {
        if (session.payment_status === "paid") {
          const retry = await grantPrepaid(session);
          if (retry) return retry;
        }
        break;
      }
      const accountId = session.metadata?.accountId;
      const customerId =
        typeof session.customer === "string" ? session.customer : session.customer?.id;

      if (accountId && customerId) {
        await setAccountStripeIds(accountId, { stripeCustomerId: customerId });
        const retry = await applyPlanFromStripeCustomer(customerId, accountId);
        if (retry) return retry;
      }
      break;
    }
    case "checkout.session.async_payment_succeeded": {
      const session = event.data.object as Stripe.Checkout.Session;
      if (session.mode === "payment") {
        const retry = await grantPrepaid(session);
        if (retry) return retry;
      }
      break;
    }
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      const stale = event.data.object as Stripe.Subscription;
      const customerId =
        typeof stale.customer === "string" ? stale.customer : stale.customer.id;
      const retry = await applyPlanFromStripeCustomer(customerId);
      if (retry) return retry;
      break;
    }
    case "invoice.payment_failed": {
      const invoice = event.data.object as Stripe.Invoice;
      const customerId =
        typeof invoice.customer === "string" ? invoice.customer : invoice.customer?.id;
      if (!customerId) break;
      // parent.subscription_details links the failed invoice to a subscription when present.
      void invoice.parent?.subscription_details;
      const retry = await applyPlanFromStripeCustomer(customerId);
      if (retry) return retry;
      break;
    }
    default:
      break;
  }

  return NextResponse.json({ received: true });
}

async function applyPlanFromStripeCustomer(
  customerId: string,
  checkoutAccountId?: string,
): Promise<NextResponse | null> {
  let account = await getAccountByStripeCustomerId(customerId);
  if (!account && checkoutAccountId) {
    account = await getAccountById(checkoutAccountId);
    if (account && !account.stripeCustomerId) {
      await setAccountStripeIds(checkoutAccountId, { stripeCustomerId: customerId });
      account = await getAccountById(checkoutAccountId);
    }
  }
  if (!account) return null;

  const stripeCustomerId = account.stripeCustomerId ?? customerId;
  if (!stripeCustomerId) return null;

  try {
    const reader = stripeReaderFromClient(getStripe());
    const update = await syncAccountBillingFromStripe({
      reader,
      account: {
        id: account.id,
        plan: account.plan,
        stripeSubscriptionId: account.stripeSubscriptionId,
        proUntil: account.proUntil,
        stripeCustomerId,
      },
    });
    await updateAccountPlan(account.id, update.plan);
    await setAccountStripeIds(account.id, {
      stripeCustomerId,
      stripeSubscriptionId: update.stripeSubscriptionId,
    });
    return null;
  } catch (error) {
    if (error instanceof StripeGuardUnreadableError) {
      return NextResponse.json({ error: "stripe_unreadable" }, { status: 500 });
    }
    throw error;
  }
}

const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = __disallowed;