import { NextRequest, NextResponse } from "next/server";
import Stripe from "stripe";
import { applyPrepaidCheckoutSession, PrepaidGrantError } from "@/lib/billing/prepaid-webhook";
import { applySubscriptionToAccount } from "@/lib/billing/subscription-guard";
import { getStripe } from "@/lib/billing/stripe";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import {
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

async function applyPlanFromSubscription(subscription: Stripe.Subscription): Promise<void> {
  const customerId =
    typeof subscription.customer === "string" ? subscription.customer : subscription.customer.id;

  const account = await getAccountByStripeCustomerId(customerId);
  if (!account) return;

  const guardSub = {
    id: subscription.id,
    status: subscription.status,
    created: subscription.created,
    items: subscription.items,
    metadata: subscription.metadata as Record<string, string> | undefined,
  };
  const update = applySubscriptionToAccount({
    account: {
      id: account.id,
      plan: account.plan,
      stripeSubscriptionId: account.stripeSubscriptionId,
      proUntil: account.proUntil,
    },
    subscription: guardSub,
    now: new Date(),
  });

  await updateAccountPlan(account.id, update.plan);
  await setAccountStripeIds(account.id, {
    stripeSubscriptionId: update.stripeSubscriptionId,
  });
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
        const subscriptionId =
          typeof session.subscription === "string" ? session.subscription : null;

        await setAccountStripeIds(accountId, {
          stripeCustomerId: customerId,
          stripeSubscriptionId: subscriptionId,
        });

        // Derive plan from Stripe price ID — never trust session.metadata.plan alone.
        if (subscriptionId) {
          const subscription = await getStripe().subscriptions.retrieve(subscriptionId);
          await applyPlanFromSubscription(subscription);
        }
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
      // 2026-08-15 (audit): Stripe does not guarantee delivery order, and a
      // failed delivery is retried later — so an `updated` event carrying an
      // OLDER plan can arrive after a newer one already applied (e.g. a
      // customer changes plan twice in quick succession and one delivery
      // attempt is delayed). Trusting the event's own embedded snapshot lets
      // that stale delivery overwrite the account with a plan that no longer
      // reflects the real subscription. Re-fetching by ID gets Stripe's
      // CURRENT state regardless of which event triggered this delivery —
      // the same pattern `checkout.session.completed` and
      // `invoice.payment_failed` above already use.
      const stale = event.data.object as Stripe.Subscription;
      const subscription = await getStripe().subscriptions.retrieve(stale.id);
      await applyPlanFromSubscription(subscription);
      break;
    }
    case "invoice.payment_failed": {
      const invoice = event.data.object as Stripe.Invoice;
      const customerId =
        typeof invoice.customer === "string" ? invoice.customer : invoice.customer?.id;
      if (!customerId) break;
      const failedAccount = await getAccountByStripeCustomerId(customerId);
      if (!failedAccount) break;
      const subscriptionId =
        subscriptionIdFromInvoice(invoice) ?? failedAccount.stripeSubscriptionId;
      if (!subscriptionId) break;
      const subscription = await getStripe().subscriptions.retrieve(subscriptionId);
      await applyPlanFromSubscription(subscription);
      break;
    }
    default:
      break;
  }

  return NextResponse.json({ received: true });
}

function subscriptionIdFromInvoice(invoice: Stripe.Invoice): string | null {
  const fromParent = invoice.parent?.subscription_details?.subscription;
  if (typeof fromParent === "string") return fromParent;
  if (fromParent && typeof fromParent === "object" && "id" in fromParent) {
    return fromParent.id;
  }
  return null;
}
const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
