// Daily read-only Stripe settings check against plans.ts (prices.retrieve, webhookEndpoints.list).
import type Stripe from "stripe";
import { BILLING_PLANS, PREPAID_PACKS, type PaidPlan } from "@/lib/billing/plans";
import { getStripe } from "@/lib/billing/stripe";

export type BillingConfigCheckStatus = "ok" | "mismatch" | "unread" | "not_configured";

export type BillingConfigCheckItem = {
  item: string;
  status: BillingConfigCheckStatus;
  reason?: string;
};

export type BillingConfigCheckResult = {
  items: BillingConfigCheckItem[];
  allOk: boolean;
};

const STRIPE_CALL_TIMEOUT_MS = 12_000;

const SUBSCRIPTION_PRICE_ITEMS: { item: string; plan: PaidPlan }[] = [
  { item: "stripe_price_pro", plan: "pro" },
  { item: "stripe_price_scale", plan: "scale" },
];

const PREPAID_PRICE_ITEMS = [
  { item: "stripe_price_prepaid_pack5", pack: "pack5" as const },
  { item: "stripe_price_prepaid_pack20", pack: "pack20" as const },
];

/** Event types the billing webhook route handles. tests/billing-config-check.test.ts compares this list with the route's cases. */
export const BILLING_WEBHOOK_EVENTS = [
  "checkout.session.async_payment_succeeded",
  "checkout.session.completed",
  "customer.subscription.deleted",
  "customer.subscription.updated",
  "invoice.payment_failed",
] as const;

function withStripeTimeout<T>(work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("stripe_timeout")), STRIPE_CALL_TIMEOUT_MS);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function stripeClientOrNull(): Promise<Stripe | null> {
  try {
    return getStripe();
  } catch {
    return null;
  }
}

function checkSecretKey(): BillingConfigCheckItem {
  const item = "stripe_secret_key";
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) {
    return { item, status: "not_configured" };
  }
  if (/^(sk|rk)_live_/.test(key)) {
    return { item, status: "ok" };
  }
  if (/^(sk|rk)_test_/.test(key)) {
    return { item, status: "mismatch", reason: "test_key" };
  }
  return { item, status: "mismatch", reason: "unknown_key" };
}

function expectedWebhookUrl(): string | null {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL;
  if (!appUrl) return null;
  return `${appUrl.replace(/\/$/, "")}/api/billing/webhook`;
}

async function retrievePrice(stripe: Stripe, priceId: string): Promise<Stripe.Price> {
  return withStripeTimeout(stripe.prices.retrieve(priceId));
}

function validateSubscriptionPrice(
  item: string,
  plan: PaidPlan,
  price: Stripe.Price,
): BillingConfigCheckItem {
  const expectedUsd = BILLING_PLANS[plan].monthlyUsd;
  if (!price.active) {
    return { item, status: "mismatch", reason: "inactive" };
  }
  if (price.currency !== "usd") {
    return { item, status: "mismatch", reason: "currency" };
  }
  if (price.unit_amount !== expectedUsd * 100) {
    return { item, status: "mismatch", reason: "amount" };
  }
  const recurring = price.recurring;
  if (!recurring || recurring.interval !== "month" || (recurring.interval_count ?? 1) !== 1) {
    return { item, status: "mismatch", reason: "interval" };
  }
  if (!price.livemode) {
    return { item, status: "mismatch", reason: "test_mode" };
  }
  return { item, status: "ok" };
}

function validatePrepaidPrice(
  item: string,
  pack: keyof typeof PREPAID_PACKS,
  price: Stripe.Price,
): BillingConfigCheckItem {
  const expectedUsd = PREPAID_PACKS[pack].usd;
  if (!price.active) {
    return { item, status: "mismatch", reason: "inactive" };
  }
  if (price.currency !== "usd") {
    return { item, status: "mismatch", reason: "currency" };
  }
  if (price.unit_amount !== expectedUsd * 100) {
    return { item, status: "mismatch", reason: "amount" };
  }
  if (price.recurring) {
    return { item, status: "mismatch", reason: "recurring" };
  }
  if (!price.livemode) {
    return { item, status: "mismatch", reason: "test_mode" };
  }
  return { item, status: "ok" };
}

async function checkSubscriptionPrice(plan: PaidPlan, item: string): Promise<BillingConfigCheckItem> {
  const priceId = BILLING_PLANS[plan].stripePriceId();
  if (!priceId) {
    return { item, status: "not_configured" };
  }
  const stripe = await stripeClientOrNull();
  if (!stripe) {
    return { item, status: "unread" };
  }
  try {
    const price = await retrievePrice(stripe, priceId);
    return validateSubscriptionPrice(item, plan, price);
  } catch {
    return { item, status: "unread" };
  }
}

async function checkPrepaidPrice(
  pack: keyof typeof PREPAID_PACKS,
  item: string,
): Promise<BillingConfigCheckItem> {
  const priceId = PREPAID_PACKS[pack].stripePriceId();
  if (!priceId) {
    return { item, status: "not_configured" };
  }
  const stripe = await stripeClientOrNull();
  if (!stripe) {
    return { item, status: "unread" };
  }
  try {
    const price = await retrievePrice(stripe, priceId);
    return validatePrepaidPrice(item, pack, price);
  } catch {
    return { item, status: "unread" };
  }
}

const WEBHOOK_LIST_MAX_PAGES = 20;

async function listAllWebhookEndpoints(stripe: Stripe): Promise<Stripe.WebhookEndpoint[]> {
  const out: Stripe.WebhookEndpoint[] = [];
  let startingAfter: string | undefined;
  for (let pageNum = 1; pageNum <= WEBHOOK_LIST_MAX_PAGES; pageNum++) {
    const page = await withStripeTimeout(
      stripe.webhookEndpoints.list({
        limit: 100,
        ...(startingAfter ? { starting_after: startingAfter } : {}),
      }),
    );
    out.push(...page.data);
    if (!page.has_more || page.data.length === 0) break;
    if (pageNum === WEBHOOK_LIST_MAX_PAGES) {
      throw new Error("webhook_list_page_limit");
    }
    startingAfter = page.data[page.data.length - 1]!.id;
  }
  return out;
}

async function checkWebhookEndpoint(): Promise<BillingConfigCheckItem> {
  const item = "stripe_webhook";
  const targetUrl = expectedWebhookUrl();
  if (!targetUrl) {
    return { item, status: "not_configured" };
  }
  const stripe = await stripeClientOrNull();
  if (!stripe) {
    return { item, status: "unread" };
  }
  try {
    const endpoints = await listAllWebhookEndpoints(stripe);
    const matches = endpoints.filter((endpoint) => endpoint.url === targetUrl);
    if (matches.length === 0) {
      return { item, status: "mismatch", reason: "missing" };
    }
    const active = matches.filter((endpoint) => endpoint.status === "enabled");
    if (active.length === 0) {
      return { item, status: "mismatch", reason: "disabled" };
    }
    if (active.length > 1) {
      return { item, status: "mismatch", reason: "duplicate" };
    }
    const endpoint = active[0]!;
    const required = BILLING_WEBHOOK_EVENTS;
    const enabled = new Set(endpoint.enabled_events);
    if (enabled.has("*")) {
      return { item, status: "ok" };
    }
    const missingEvent = required.find((eventType) => !enabled.has(eventType));
    if (missingEvent) {
      return { item, status: "mismatch", reason: "events_missing" };
    }
    return { item, status: "ok" };
  } catch {
    return { item, status: "unread" };
  }
}

export async function runBillingConfigCheck(): Promise<BillingConfigCheckResult> {
  const tasks: Promise<BillingConfigCheckItem>[] = [
    Promise.resolve(checkSecretKey()),
    ...SUBSCRIPTION_PRICE_ITEMS.map(({ item, plan }) => checkSubscriptionPrice(plan, item)),
    ...PREPAID_PRICE_ITEMS.map(({ item, pack }) => checkPrepaidPrice(pack, item)),
    checkWebhookEndpoint(),
  ];

  const settled = await Promise.all(tasks);
  const allOk = settled.every((row) => row.status === "ok");
  return { items: settled, allOk };
}
