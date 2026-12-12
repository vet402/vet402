// ============================================================
// createPrepaidCheckoutSession を export する。
// 入口: createPrepaidCheckoutSession。
// ============================================================
import Stripe from "stripe";
import { PREPAID_PACKS, type PrepaidPackId } from "./plans";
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

  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";

  let customerId = params.customerId ?? undefined;
  if (!customerId) {
    const customer = await stripe.customers.create({
      email: params.email,
      metadata: { accountId: params.accountId },
    });
    customerId = customer.id;
  }

  const metadata = {
    kind: "prepaid",
    pack: params.pack,
    accountId: params.accountId,
  };

  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    customer: customerId,
    line_items: [{ price: priceId, quantity: 1 }],
    success_url: `${appUrl}/dashboard/billing?checkout=success`,
    cancel_url: `${appUrl}/dashboard/billing?checkout=cancelled`,
    metadata,
    payment_intent_data: { metadata },
  });

  if (!session.url) {
    throw new Error("stripe_checkout_failed");
  }

  return { url: session.url, customerId };
}