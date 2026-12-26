import { NextRequest, NextResponse } from "next/server";
import Stripe from "stripe";
import { applyPrepaidCheckoutSession, PrepaidGrantError } from "@/lib/billing/prepaid-webhook";
import {
  StripeGuardUnreadableError,
  UnknownStripePriceError,
  stripeReaderFromClient,
  syncAccountBillingFromStripe,
  type AccountBillingSnapshot,
} from "@/lib/billing/subscription-guard";
import { getStripe } from "@/lib/billing/stripe";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import {
  getAccountById,
  getAccountByStripeCustomerId,
  setAccountStripeIds,
  applyAccountBilling,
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
        const eventSubscriptionId =
          typeof session.subscription === "string" ? session.subscription : session.subscription?.id ?? null;
        await setAccountStripeIds(accountId, { stripeCustomerId: customerId });
        const retry = await applyPlanFromStripeCustomer(customerId, accountId, eventSubscriptionId);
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
      const retry = await applyPlanFromStripeCustomer(customerId, undefined, stale.id);
      if (retry) return retry;
      break;
    }
    case "invoice.payment_failed": {
      const invoice = event.data.object as Stripe.Invoice;
      const customerId =
        typeof invoice.customer === "string" ? invoice.customer : invoice.customer?.id;
      if (!customerId) break;
      const details = invoice.parent?.subscription_details?.subscription;
      const invoiceSubscriptionId = typeof details === "string" ? details : details?.id ?? null;
      const retry = await applyPlanFromStripeCustomer(customerId, undefined, invoiceSubscriptionId);
      if (retry) return retry;
      break;
    }
    default:
      break;
  }

  return NextResponse.json({ received: true });
}

const MAX_SYNC_READS = 4;

/** 二重の支払いは、起きた後でも必ず人が気づけるように記録する。期間は書いた瞬間の行の値を使う。 */
function reportPaidTwice(accountId: string, billing: AccountBillingSnapshot, proUntil: Date | null): void {
  if (billing.alertTwoSubscriptions) {
    logServerErrorSafe("billing_two_subscriptions", new Error(`account ${accountId}`));
  }
  if (billing.stripeSubscriptionId && proUntil && proUntil.getTime() > Date.now()) {
    logServerErrorSafe(
      "billing_card_and_usdc",
      new Error(`account ${accountId} subscription ${billing.stripeSubscriptionId} usdc_until ${proUntil.toISOString()}`),
    );
  }
}

async function applyPlanFromStripeCustomer(
  customerId: string,
  checkoutAccountId?: string,
  eventSubscriptionId?: string | null,
): Promise<NextResponse | null> {
  let account = await getAccountByStripeCustomerId(customerId);
  if (!account && checkoutAccountId) {
    account = await getAccountById(checkoutAccountId);
    if (account && !account.stripeCustomerId) {
      await setAccountStripeIds(checkoutAccountId, { stripeCustomerId: customerId });
      account = await getAccountById(checkoutAccountId);
    }
  }
  if (!account) {
    if (!checkoutAccountId) return null;
    // 払われたのに口座が見つからない。200 を返すと誰も気づかない。
    logServerErrorSafe("billing_account_not_found", new Error(`account ${checkoutAccountId} customer ${customerId}`));
    return NextResponse.json({ error: "account_not_found" }, { status: 500 });
  }

  const stripeCustomerId = account.stripeCustomerId ?? customerId;
  if (!stripeCustomerId) return null;

  try {
    const reader = stripeReaderFromClient(getStripe());
    const read = (at: { plan: string; stripeSubscriptionId: string | null; proUntil: Date | null }) =>
      syncAccountBillingFromStripe({
        reader,
        account: {
          id: account.id,
          plan: at.plan,
          stripeSubscriptionId: at.stripeSubscriptionId,
          proUntil: at.proUntil,
          stripeCustomerId,
        },
        eventSubscriptionId,
      });
    // Stripe の読みが2回連続で同じになるまで書かない。途中で書くと USDC 期間中に free が入る。
    let prev = await read(account);
    let next = await read(account);
    let reads = 2;
    while (prev.plan !== next.plan || prev.stripeSubscriptionId !== next.stripeSubscriptionId) {
      if (reads >= MAX_SYNC_READS) {
        logServerErrorSafe("billing_webhook_not_settled", new Error(`account ${account.id}`));
        return NextResponse.json({ error: "billing_changing" }, { status: 500 });
      }
      prev = next;
      next = await read(account);
      reads++;
    }
    const written = await applyAccountBilling(account.id, {
      plan: next.plan,
      stripeCustomerId,
      stripeSubscriptionId: next.stripeSubscriptionId,
    });
    reportPaidTwice(account.id, next, written.proUntil);
    return null;
  } catch (error) {
    if (error instanceof UnknownStripePriceError) {
      // 払っている人の価格が読めない。権利は変えずに記録する。STRIPE_PRICE_*_PREVIOUS を直せば、Stripe の送り直しで付く。
      logServerErrorSafe("billing_price_unknown", error);
      return NextResponse.json({ error: "price_unknown" }, { status: 500 });
    }
    if (error instanceof StripeGuardUnreadableError) {
      return NextResponse.json({ error: "stripe_unreadable" }, { status: 500 });
    }
    throw error;
  }
}

const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = __disallowed;