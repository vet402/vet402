// ============================================================
// __setPrepaidLineItemPriceForTests、applyPrepaidCheckoutSession を export する。
// 入口: __setPrepaidLineItemPriceForTests、applyPrepaidCheckoutSession。
// ============================================================
import type Stripe from "stripe";
import { packFromStripePriceId } from "./plans";
import { getStripe } from "./stripe";
import { logServerErrorSafe } from "@/lib/util/log-safe";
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

/** 払われたのに回数を付けられなかった。webhook は 5xx を返し、Stripe が送り直す。 */
export class PrepaidGrantError extends Error {
  constructor(reason: string, sessionId: string, priceId?: string) {
    super(`${reason} session=${sessionId}${priceId ? ` price=${priceId}` : ""}`);
    this.name = "PrepaidGrantError";
  }
}

/**
 * Grant prepaid credits from a paid Checkout Session (`mode: "payment"`).
 * Credits are determined from Stripe line-item Price IDs, not session metadata.
 */
export async function applyPrepaidCheckoutSession(session: Stripe.Checkout.Session): Promise<void> {
  const accountId = session.metadata?.accountId;
  if (!accountId) {
    // vet402 の購入の画面が作った物ではない。付ける相手がいないので、記録だけ残す。
    logServerErrorSafe("prepaid_webhook_no_account", new Error(`session=${session.id}`));
    return;
  }

  const priceId = await lineItemPrice(session.id);
  // 払い終えた購入に何も付けないまま 200 を返すと、Stripe は送り直さない。投げて 5xx にし、設定を直せば付くようにする。
  if (!priceId) throw new PrepaidGrantError("prepaid_price_missing", session.id);

  const pack = packFromStripePriceId(priceId);
  if (!pack) throw new PrepaidGrantError("prepaid_price_unknown", session.id, priceId);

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