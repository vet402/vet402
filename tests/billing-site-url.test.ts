// billing-site-url: Stripe billing URLs follow SITE_URL except loopback NEXT_PUBLIC_APP_URL.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type Stripe from "stripe";
import { billingBaseUrl } from "@/lib/billing/base-url";
import { BILLING_WEBHOOK_EVENTS, runBillingConfigCheck } from "@/lib/billing/config-check";
import { SITE_URL } from "@/lib/site-url";
import { subscriptionCheckoutUrls } from "@/lib/billing/subscription-guard";

const SITE_ORIGIN = SITE_URL.replace(/\/+$/, "");

function withAppUrl<T>(value: string | undefined, fn: () => T): T {
  const prev = process.env.NEXT_PUBLIC_APP_URL;
  if (value === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
  else process.env.NEXT_PUBLIC_APP_URL = value;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = prev;
  }
}

test("billingBaseUrl matrix matches deployment rules", () => {
  const cases: Array<{ env?: string; want: string }> = [
    { want: SITE_ORIGIN },
    { env: "", want: SITE_ORIGIN },
    { env: "   \n", want: SITE_ORIGIN },
    { env: "https://vet402.com", want: SITE_ORIGIN },
    { env: "https://vet402.com/\n", want: SITE_ORIGIN },
    { env: "https://www.vet402.com", want: SITE_ORIGIN },
    { env: "https://old.example", want: SITE_ORIGIN },
    { env: "not-a-url", want: SITE_ORIGIN },
    { env: "http://localhost:3000", want: "http://localhost:3000" },
    { env: "http://localhost:3000/", want: "http://localhost:3000" },
    { env: "http://127.0.0.1:3101", want: "http://127.0.0.1:3101" },
    { env: "https://localhost.example.com", want: SITE_ORIGIN },
  ];
  for (const c of cases) {
    const got = withAppUrl(c.env, () => billingBaseUrl());
    assert.equal(got, c.want, JSON.stringify(c));
  }
});

test("billing modules share billingBaseUrl", () => {
  for (const path of [
    "src/lib/billing/config-check.ts",
    "src/lib/billing/stripe.ts",
    "src/lib/billing/subscription-guard.ts",
  ]) {
    const src = readFileSync(path, "utf8");
    assert.match(src, /billingBaseUrl\(/);
    assert.doesNotMatch(src, /process\.env\.NEXT_PUBLIC_APP_URL/);
  }
});

test("subscription checkout and portal URLs follow billingBaseUrl", async () => {
  withAppUrl("http://127.0.0.1:3101", () => {
    const urls = subscriptionCheckoutUrls("subscription");
    assert.equal(
      urls.success,
      "http://127.0.0.1:3101/dashboard/billing?checkout=success&kind=subscription",
    );
    assert.equal(urls.cancel, "http://127.0.0.1:3101/dashboard/billing?checkout=cancelled");
  });

  withAppUrl("https://example.test", () => {
    const urls = subscriptionCheckoutUrls("prepaid");
    assert.equal(
      urls.success,
      `${SITE_ORIGIN}/dashboard/billing?checkout=success&kind=prepaid`,
    );
    assert.equal(urls.cancel, `${SITE_ORIGIN}/dashboard/billing?checkout=cancelled`);
  });

  const { __setStripeForTests, __clearStripeForTests, createBillingPortalSession } = await import(
    "@/lib/billing/stripe"
  );
  let returnUrl: string | undefined;
  __setStripeForTests({
    billingPortal: {
      sessions: {
        create: async (params: Stripe.BillingPortal.SessionCreateParams) => {
          returnUrl = params.return_url;
          return { url: "https://billing.stripe.com/p/session_test" } as Stripe.BillingPortal.Session;
        },
      },
    },
  } as unknown as Stripe);
  const prev = process.env.NEXT_PUBLIC_APP_URL;
  try {
    process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
    await createBillingPortalSession("cus_matrix");
    assert.equal(returnUrl, "http://localhost:3000/dashboard/billing");

    process.env.NEXT_PUBLIC_APP_URL = "https://wrong.example";
    await createBillingPortalSession("cus_matrix");
    assert.equal(returnUrl, `${SITE_ORIGIN}/dashboard/billing`);

    delete process.env.NEXT_PUBLIC_APP_URL;
    await createBillingPortalSession("cus_matrix");
    assert.equal(returnUrl, `${SITE_ORIGIN}/dashboard/billing`);
  } finally {
    __clearStripeForTests();
    if (prev === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = prev;
  }
});

test("config check matches webhook on SITE_URL when APP_URL is production-like", async () => {
  const webhookUrl = `${SITE_ORIGIN}/api/billing/webhook`;
  const { __setStripeForTests, __clearStripeForTests } = await import("@/lib/billing/stripe");
  __setStripeForTests({
    prices: { retrieve: async () => ({}) as Stripe.Price },
    webhookEndpoints: {
      list: async () => ({
        data: [
          {
            id: "we_site",
            object: "webhook_endpoint",
            url: webhookUrl,
            enabled_events: [...BILLING_WEBHOOK_EVENTS],
            status: "enabled",
          } as Stripe.WebhookEndpoint,
        ],
        has_more: false,
      }),
    },
  } as unknown as Stripe);
  const prevKey = process.env.STRIPE_SECRET_KEY;
  const prevApp = process.env.NEXT_PUBLIC_APP_URL;
  process.env.STRIPE_SECRET_KEY = "sk_live_matrix_billing_site_url";
  process.env.NEXT_PUBLIC_APP_URL = "https://wrong.example";
  try {
    const res = await runBillingConfigCheck();
    const row = res.items.find((i) => i.item === "stripe_webhook");
    assert.equal(row?.status, "ok");
  } finally {
    __clearStripeForTests();
    if (prevKey === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = prevKey;
    if (prevApp === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = prevApp;
  }
});

test("setup-stripe-webhook uses the same event list as config-check", () => {
  const src = readFileSync("scripts/setup-stripe-webhook.ts", "utf8");
  assert.match(src, /BILLING_WEBHOOK_EVENTS/);
  assert.match(src, /billingBaseUrl/);
  assert.doesNotMatch(src, /const EVENTS/);
  assert.deepEqual(
    [...src.matchAll(/enabled_events:\s*\[\.\.\.BILLING_WEBHOOK_EVENTS\]/g)].length,
    1,
  );
});