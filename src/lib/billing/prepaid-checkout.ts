// ============================================================
// createPrepaidCheckoutSession を export する。
// 入口: createPrepaidCheckoutSession。
// ============================================================
import Stripe from "stripe";
import { PREPAID_PACKS, type PrepaidPackId } from "./plans";
import { ensureStripeCustomer, subscriptionCheckoutUrls, stripeReaderFromClient } from "./subscription-guard";
import { getStripe } from "./stripe";

export async function createPrepaidCheckoutSession(params: {
  accountId: string;
  email: string;
  pack: PrepaidPackId;
  customerId?: string | null;
}): Promise<{ url: string; customerId: string }> {
  const stripe = getStripe();
  const packDef = PREPAID_PACKS[params.pack];
  const priceId = packDef.stripePriceId();
  if (!priceId) {
    throw new Error("stripe_price_not_configured");
  }

  const reader = stripeReaderFromClient(stripe);
  const customerId = await ensureStripeCustomer({
    reader,
    accountId: params.accountId,
    email: params.email,
    customerId: params.customerId,
  });
  const urls = subscriptionCheckoutUrls("prepaid");

  const metadata = {
    kind: "prepaid",
    pack: params.pack,
    accountId: params.accountId,
  };

  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    customer: customerId,
    line_items: [{ price: priceId, quantity: 1 }],
    success_url: urls.success,
    cancel_url: urls.cancel,
    metadata,
    payment_intent_data: { metadata },
  });

  if (!session.url) {
    throw new Error("stripe_checkout_failed");
  }

  return { url: session.url, customerId };
}