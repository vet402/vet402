// ============================================================
// __setPrepaidLineItemPriceForTests、applyPrepaidCheckoutSession を export する。
// 入口: __setPrepaidLineItemPriceForTests、applyPrepaidCheckoutSession。
// ============================================================
import type Stripe from "stripe";
import { packFromStripePriceId } from "./plans";
import { getStripe } from "./stripe";
import { accountIsOwnOperator, recordPrepaidPurchase } from "@/lib/db/prepaid";

type LineItemPriceLookup = (sessionId: string) => Promise<string | null>;

async function stripeLineItemPrice(sessionId: string): Promise<string | null> {
  const lineItems = await getStripe().checkout.sessions.listLineItems(sessionId, { limit: 1 });
  return lineItems.data[0]?.price?.id ?? null;
}

let lineItemPrice: LineItemPriceLookup = stripeLineItemPrice;

/** TEST-ONLY seam: replace the Stripe line-item lookup. Never called on a production path. */
export function __setPrepaidLineItemPriceForTests(fn: LineItemPriceLookup | null): void {
  lineItemPrice = fn ?? stripeLineItemPrice;
}

/**
 * Grant prepaid credits from a paid Checkout Session (`mode: "payment"`).
 * Credits are determined from Stripe line-item Price IDs, not session metadata.
 */
export async function applyPrepaidCheckoutSession(session: Stripe.Checkout.Session): Promise<void> {
  const accountId = session.metadata?.accountId;
  if (!accountId) return;

  const priceId = await lineItemPrice(session.id);
  if (!priceId) return;

  const pack = packFromStripePriceId(priceId);
  if (!pack) return;

  const purchasedAt = new Date(
    (session as Stripe.Checkout.Session & { status_transitions?: { paid_at?: number } })
      .status_transitions?.paid_at != null
      ? (session as Stripe.Checkout.Session & { status_transitions: { paid_at: number } })
          .status_transitions.paid_at * 1000
      : Date.now(),
  );

  const isOwnAccount = await accountIsOwnOperator(accountId);

  await recordPrepaidPurchase({
    userId: accountId,
    stripeSessionId: session.id,
    priceId,
    credits: pack.credits,
    amountUsdCents: pack.amountUsdCents,
    isOwnAccount,
    purchasedAt,
  });
}