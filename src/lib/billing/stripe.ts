// ============================================================
// getStripe、SubscriptionNotChangeableError、changeSubscriptionPlan、createBillingPortalSession を export する。
// 入口: getStripe、SubscriptionNotChangeableError、changeSubscriptionPlan、createBillingPortalSession。
// ============================================================
import Stripe from "stripe";
import { BILLING_PLANS, type PaidPlan } from "./plans";
import { checkoutDisposition } from "./subscription-status";

let stripeClient: Stripe | null = null;
let stripeClientForTests: Stripe | null | undefined;

export function __setStripeForTests(client: Stripe | null): void {
  stripeClientForTests = client;
  stripeClient = client;
}

export function __clearStripeForTests(): void {
  stripeClientForTests = undefined;
  stripeClient = null;
}

export function getStripe(): Stripe {
  if (stripeClientForTests !== undefined) {
    if (!stripeClientForTests) {
      throw new Error("STRIPE_SECRET_KEY is not configured");
    }
    return stripeClientForTests;
  }
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) {
    throw new Error("STRIPE_SECRET_KEY is not configured");
  }

  if (!stripeClient) {
    stripeClient = new Stripe(key);
  }

  return stripeClient;
}

/**
 * Thrown when an existing subscription can't be changed in place.
 * `stripeStatus` tells the caller whether to open a fresh Checkout
 * (`canceled`) or refuse and send the customer to the portal (`past_due`).
 */
export class SubscriptionNotChangeableError extends Error {
  readonly stripeStatus: string;
  constructor(stripeStatus: string) {
    super("subscription_not_changeable");
    this.stripeStatus = stripeStatus;
  }
}

/**
 * Swap the price on an already-active subscription instead of creating a new
 * Checkout Session, which would otherwise leave the customer with two
 * concurrent subscriptions (double billing) when switching plans.
 */
export async function changeSubscriptionPlan(params: {
  subscriptionId: string;
  plan: PaidPlan;
}): Promise<{ subscriptionId: string }> {
  const stripe = getStripe();
  const priceId = BILLING_PLANS[params.plan].stripePriceId();
  if (!priceId) {
    throw new Error("stripe_price_not_configured");
  }

  const subscription = await stripe.subscriptions.retrieve(params.subscriptionId);
  if (checkoutDisposition(subscription.status) !== "change_in_place") {
    throw new SubscriptionNotChangeableError(subscription.status);
  }

  const itemId = subscription.items.data[0]?.id;
  if (!itemId) {
    throw new SubscriptionNotChangeableError(subscription.status);
  }

  const updated = await stripe.subscriptions.update(params.subscriptionId, {
    items: [{ id: itemId, price: priceId }],
    proration_behavior: "create_prorations",
    metadata: { ...subscription.metadata, plan: params.plan },
  });

  return { subscriptionId: updated.id };
}

export async function createBillingPortalSession(customerId: string): Promise<string> {
  const stripe = getStripe();
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";

  const session = await stripe.billingPortal.sessions.create({
    customer: customerId,
    return_url: `${appUrl}/dashboard/billing`,
  });

  return session.url;
}
