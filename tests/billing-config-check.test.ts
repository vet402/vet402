// billing-config-check: Stripe の読み取りだけで plans.ts と本番設定を毎日照合する。
// env -u DATABASE_URL npx tsx --test --test-concurrency=1 tests/billing-config-check.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { NextRequest } from "next/server";
import type Stripe from "stripe";
import {
  BILLING_WEBHOOK_EVENTS,
  runBillingConfigCheck,
  type BillingConfigCheckItem,
} from "@/lib/billing/config-check";

const LEAK_KEY = "sk_live_LEAK_BILLING_CFG_0123456789";
const LEAK_PRICE_PRO = "price_LEAK_PRO_BILLING_CFG";
const LEAK_PRICE_SCALE = "price_LEAK_SCALE_BILLING_CFG";
const LEAK_PRICE_PACK5 = "price_LEAK_PACK5_BILLING_CFG";
const LEAK_PRICE_PACK20 = "price_LEAK_PACK20_BILLING_CFG";
const LEAK_WEBHOOK_PATH = "https://leak-host.example/LEAK_WEBHOOK_SECRET_PATH/api/billing/webhook";

function itemOf(items: BillingConfigCheckItem[], name: string): BillingConfigCheckItem {
  const row = items.find((r) => r.item === name);
  assert.ok(row, `missing item ${name}`);
  return row!;
}

function subscriptionPrice(plan: "pro" | "scale", overrides: Partial<Stripe.Price> = {}): Stripe.Price {
  const monthlyUsd = plan === "pro" ? 49 : 199;
  return {
    id: plan === "pro" ? LEAK_PRICE_PRO : LEAK_PRICE_SCALE,
    object: "price",
    active: true,
    currency: "usd",
    unit_amount: monthlyUsd * 100,
    livemode: true,
    recurring: { interval: "month", interval_count: 1 },
    ...overrides,
  } as Stripe.Price;
}

function prepaidPrice(pack: "pack5" | "pack20", overrides: Partial<Stripe.Price> = {}): Stripe.Price {
  const usd = pack === "pack5" ? 5 : 20;
  return {
    id: pack === "pack5" ? LEAK_PRICE_PACK5 : LEAK_PRICE_PACK20,
    object: "price",
    active: true,
    currency: "usd",
    unit_amount: usd * 100,
    livemode: true,
    recurring: null,
    ...overrides,
  } as Stripe.Price;
}

type MockOpts = {
  prices?: Record<string, Stripe.Price>;
  priceThrows?: string[];
  webhookEndpoints?: Stripe.WebhookEndpoint[];
  webhookListThrows?: boolean;
  webhookPages?: Stripe.WebhookEndpoint[][];
  webhookAlwaysMore?: boolean;
};

function stripeMock(opts: MockOpts): Stripe {
  const priceThrows = new Set(opts.priceThrows ?? []);
  const pages = opts.webhookPages ?? (opts.webhookEndpoints ? [opts.webhookEndpoints] : [[]]);
  let infinitePage = 0;

  const pageIndexForCursor = (startingAfter?: string): number => {
    if (!startingAfter) return 0;
    for (let i = 0; i < pages.length - 1; i++) {
      const last = pages[i]?.[pages[i]!.length - 1];
      if (last && last.id === startingAfter) return i + 1;
    }
    return 0;
  };

  return {
    prices: {
      retrieve: async (id: string) => {
        if (priceThrows.has(id)) throw new Error("stripe_price_down");
        const price = opts.prices?.[id];
        if (!price) throw new Error("missing_price");
        return price;
      },
    },
    webhookEndpoints: {
      list: async (params?: { limit?: number; starting_after?: string }) => {
        if (opts.webhookListThrows) throw new Error("stripe_webhook_down");
        if (opts.webhookAlwaysMore) {
          infinitePage += 1;
          return {
            data: [
              {
                id: `we_infinite_${infinitePage}`,
                object: "webhook_endpoint",
                url: `https://infinite-${infinitePage}.example/w`,
                enabled_events: ["*"],
                status: "enabled",
              } as Stripe.WebhookEndpoint,
            ],
            // Ends at page 60, so a missing page cap shows as a wrong answer and not as endless memory.
            has_more: infinitePage < 60,
          };
        }
        const idx = pageIndexForCursor(params?.starting_after);
        const data = pages[idx] ?? [];
        const has_more = idx < pages.length - 1;
        return { data, has_more };
      },
    },
  } as unknown as Stripe;
}

async function withStripeEnv<T>(
  client: Stripe | null,
  env: Record<string, string | undefined>,
  fn: () => Promise<T>,
): Promise<T> {
  const prev: Record<string, string | undefined> = {};
  for (const key of Object.keys(env)) {
    prev[key] = process.env[key];
    const v = env[key];
    if (v === undefined) delete process.env[key];
    else process.env[key] = v;
  }
  const { __setStripeForTests, __clearStripeForTests } = await import("@/lib/billing/stripe");
  __setStripeForTests(client);
  try {
    return await fn();
  } finally {
    __clearStripeForTests();
    for (const key of Object.keys(env)) {
      if (prev[key] === undefined) delete process.env[key];
      else process.env[key] = prev[key];
    }
  }
}

function assertNoLeaks(text: string): void {
  assert.doesNotMatch(text, /LEAK_/);
  assert.doesNotMatch(text, /sk_live_/);
  assert.doesNotMatch(text, /rk_live_/);
  assert.doesNotMatch(text, /rk_test_/);
  assert.doesNotMatch(text, /price_LEAK/);
  assert.doesNotMatch(text, /we_[A-Za-z0-9_]+/);
  assert.doesNotMatch(text, /https:\/\//);
}

test("billing webhook events match the cases in route.ts", () => {
  const fromHelper: string[] = [...BILLING_WEBHOOK_EVENTS];
  const route = readFileSync("src/app/api/billing/webhook/route.ts", "utf8");
  const fromRoute = [...route.matchAll(/case\s+"([^"]+)":/g)].map((m) => m[1]!);
  assert.deepEqual(fromHelper, [...new Set(fromRoute)].sort());
  assert.ok(fromHelper.includes("checkout.session.async_payment_succeeded"));
  // The deployed function does not contain the repository sources, so the check must not read a file.
  assert.doesNotMatch(readFileSync("src/lib/billing/config-check.ts", "utf8"), /node:fs|process\.cwd/);

  const checkSrc = readFileSync("src/lib/billing/config-check.ts", "utf8");
  assert.match(checkSrc, /const expectedUsd = BILLING_PLANS\[plan\]\.monthlyUsd;/);
  assert.match(checkSrc, /const expectedUsd = PREPAID_PACKS\[pack\]\.usd;/);
  assert.deepEqual(
    [...checkSrc.matchAll(/if \(price\.unit_amount !== ([^)]+)\)/g)].map((m) => m[1]),
    ["expectedUsd * 100", "expectedUsd * 100"],
  );
});

test("matrix: secret key live, test, and missing", async () => {
  const live = await withStripeEnv(null, { STRIPE_SECRET_KEY: LEAK_KEY }, () => runBillingConfigCheck());
  assert.equal(itemOf(live.items, "stripe_secret_key").status, "ok");

  const testKey = await withStripeEnv(
    null,
    { STRIPE_SECRET_KEY: "sk_test_billing_cfg" },
    () => runBillingConfigCheck(),
  );
  assert.equal(itemOf(testKey.items, "stripe_secret_key").status, "mismatch");
  assert.equal(itemOf(testKey.items, "stripe_secret_key").reason, "test_key");

  const odd = await withStripeEnv(null, { STRIPE_SECRET_KEY: "other_key" }, () => runBillingConfigCheck());
  assert.equal(itemOf(odd.items, "stripe_secret_key").status, "mismatch");
  assert.equal(itemOf(odd.items, "stripe_secret_key").reason, "unknown_key");

  const missing = await withStripeEnv(null, { STRIPE_SECRET_KEY: undefined }, () => runBillingConfigCheck());
  assert.equal(itemOf(missing.items, "stripe_secret_key").status, "not_configured");

  const restricted = await withStripeEnv(
    null,
    { STRIPE_SECRET_KEY: "rk_live_billing_cfg_0123456789" },
    () => runBillingConfigCheck(),
  );
  assert.equal(itemOf(restricted.items, "stripe_secret_key").status, "ok");
  assert.doesNotMatch(JSON.stringify(restricted.items), /rk_live_/);

  const restrictedTest = await withStripeEnv(
    null,
    { STRIPE_SECRET_KEY: "rk_test_billing_cfg" },
    () => runBillingConfigCheck(),
  );
  assert.equal(itemOf(restrictedTest.items, "stripe_secret_key").status, "mismatch");
  assert.equal(itemOf(restrictedTest.items, "stripe_secret_key").reason, "test_key");
  assert.doesNotMatch(JSON.stringify(restrictedTest.items), /rk_test_/);
});

test("matrix: subscription prices ok and mismatches", async () => {
  const client = stripeMock({
    prices: {
      [LEAK_PRICE_PRO]: subscriptionPrice("pro"),
      [LEAK_PRICE_SCALE]: subscriptionPrice("scale"),
      [LEAK_PRICE_PACK5]: prepaidPrice("pack5"),
      [LEAK_PRICE_PACK20]: prepaidPrice("pack20"),
    },
    webhookEndpoints: [
      {
        id: "we_leak",
        object: "webhook_endpoint",
        url: LEAK_WEBHOOK_PATH,
        enabled_events: [...BILLING_WEBHOOK_EVENTS],
        status: "enabled",
      } as Stripe.WebhookEndpoint,
    ],
  });

  const ok = await withStripeEnv(
    client,
    {
      STRIPE_SECRET_KEY: LEAK_KEY,
      STRIPE_PRICE_PRO: LEAK_PRICE_PRO,
      STRIPE_PRICE_SCALE: LEAK_PRICE_SCALE,
      STRIPE_PRICE_PACK_5: LEAK_PRICE_PACK5,
      STRIPE_PRICE_PACK_20: LEAK_PRICE_PACK20,
      NEXT_PUBLIC_APP_URL: "https://leak-host.example/LEAK_WEBHOOK_SECRET_PATH",
    },
    () => runBillingConfigCheck(),
  );
  assert.equal(ok.allOk, true);
  assertNoLeaks(JSON.stringify(ok.items));
  for (const row of ok.items) {
    assert.deepEqual(Object.keys(row).sort(), ["item", "status"]);
  }

  const cases: Array<{ plan: "pro" | "scale"; reason: string; patch: Partial<Stripe.Price> }> = [
    { plan: "pro", reason: "inactive", patch: { active: false } },
    { plan: "pro", reason: "currency", patch: { currency: "eur" } },
    { plan: "pro", reason: "amount", patch: { unit_amount: 1 } },
    {
      plan: "pro",
      reason: "interval",
      patch: { recurring: { interval: "year", interval_count: 1 } as Stripe.Price.Recurring },
    },
    {
      plan: "pro",
      reason: "interval",
      patch: { recurring: { interval: "month", interval_count: 12 } as Stripe.Price.Recurring },
    },
    { plan: "pro", reason: "interval", patch: { recurring: undefined } },
    { plan: "pro", reason: "test_mode", patch: { livemode: false } },
    { plan: "scale", reason: "amount", patch: { unit_amount: 1 } },
  ];

  for (const c of cases) {
    const prices = {
      [LEAK_PRICE_PRO]: subscriptionPrice("pro", c.plan === "pro" ? c.patch : {}),
      [LEAK_PRICE_SCALE]: subscriptionPrice("scale", c.plan === "scale" ? c.patch : {}),
      [LEAK_PRICE_PACK5]: prepaidPrice("pack5"),
      [LEAK_PRICE_PACK20]: prepaidPrice("pack20"),
    };
    const res = await withStripeEnv(
      stripeMock({ prices, webhookEndpoints: [] }),
      {
        STRIPE_SECRET_KEY: LEAK_KEY,
        STRIPE_PRICE_PRO: LEAK_PRICE_PRO,
        STRIPE_PRICE_SCALE: LEAK_PRICE_SCALE,
        STRIPE_PRICE_PACK_5: LEAK_PRICE_PACK5,
        STRIPE_PRICE_PACK_20: LEAK_PRICE_PACK20,
        NEXT_PUBLIC_APP_URL: "https://example.test",
      },
      () => runBillingConfigCheck(),
    );
    const row = itemOf(res.items, c.plan === "pro" ? "stripe_price_pro" : "stripe_price_scale");
    assert.equal(row.status, "mismatch", c.reason);
    assert.equal(row.reason, c.reason);
    assert.equal(res.allOk, false);
    assertNoLeaks(JSON.stringify(res.items));
  }
});

test("matrix: prepaid prices and env missing", async () => {
  const client = stripeMock({
    prices: {
      [LEAK_PRICE_PRO]: subscriptionPrice("pro"),
      [LEAK_PRICE_SCALE]: subscriptionPrice("scale"),
      [LEAK_PRICE_PACK5]: prepaidPrice("pack5"),
      [LEAK_PRICE_PACK20]: prepaidPrice("pack20", { recurring: { interval: "month" } as Stripe.Price.Recurring }),
    },
  });

  const recurring = await withStripeEnv(
    client,
    {
      STRIPE_SECRET_KEY: LEAK_KEY,
      STRIPE_PRICE_PRO: LEAK_PRICE_PRO,
      STRIPE_PRICE_SCALE: LEAK_PRICE_SCALE,
      STRIPE_PRICE_PACK_5: LEAK_PRICE_PACK5,
      STRIPE_PRICE_PACK_20: LEAK_PRICE_PACK20,
    },
    () => runBillingConfigCheck(),
  );
  assert.equal(itemOf(recurring.items, "stripe_price_prepaid_pack20").status, "mismatch");
  assert.equal(itemOf(recurring.items, "stripe_price_prepaid_pack20").reason, "recurring");
  assert.equal(recurring.allOk, false);

  const prepaidBasePrices = () => ({
    [LEAK_PRICE_PRO]: subscriptionPrice("pro"),
    [LEAK_PRICE_SCALE]: subscriptionPrice("scale"),
    [LEAK_PRICE_PACK5]: prepaidPrice("pack5"),
    [LEAK_PRICE_PACK20]: prepaidPrice("pack20"),
  });
  const prepaidGoodWebhook = (url: string) =>
    ({
      id: "we_prepaid",
      object: "webhook_endpoint",
      url,
      enabled_events: [...BILLING_WEBHOOK_EVENTS],
      status: "enabled",
    }) as Stripe.WebhookEndpoint;
  const prepaidBaseEnv = {
    STRIPE_SECRET_KEY: LEAK_KEY,
    STRIPE_PRICE_PRO: LEAK_PRICE_PRO,
    STRIPE_PRICE_SCALE: LEAK_PRICE_SCALE,
    STRIPE_PRICE_PACK_5: LEAK_PRICE_PACK5,
    STRIPE_PRICE_PACK_20: LEAK_PRICE_PACK20,
    NEXT_PUBLIC_APP_URL: "https://example.test",
  };
  const prepaidCases: Array<{ reason: string; patch: Partial<Stripe.Price> }> = [
    { reason: "inactive", patch: { active: false } },
    { reason: "currency", patch: { currency: "eur" } },
    { reason: "amount", patch: { unit_amount: 1 } },
    { reason: "test_mode", patch: { livemode: false } },
  ];
  for (const c of prepaidCases) {
    const res = await withStripeEnv(
      stripeMock({
        prices: {
          ...prepaidBasePrices(),
          [LEAK_PRICE_PACK5]: prepaidPrice("pack5", c.patch),
        },
        webhookEndpoints: [prepaidGoodWebhook("https://example.test/api/billing/webhook")],
      }),
      prepaidBaseEnv,
      () => runBillingConfigCheck(),
    );
    const row = itemOf(res.items, "stripe_price_prepaid_pack5");
    assert.equal(row.status, "mismatch", c.reason);
    assert.equal(row.reason, c.reason);
    assert.equal(res.allOk, false);
    assertNoLeaks(JSON.stringify(res.items));
  }

  const prepaidUnread = await withStripeEnv(
    stripeMock({
      prices: prepaidBasePrices(),
      priceThrows: [LEAK_PRICE_PACK5],
      webhookEndpoints: [prepaidGoodWebhook("https://example.test/api/billing/webhook")],
    }),
    prepaidBaseEnv,
    () => runBillingConfigCheck(),
  );
  assert.equal(itemOf(prepaidUnread.items, "stripe_price_prepaid_pack5").status, "unread");
  assert.equal(prepaidUnread.allOk, false);
  assertNoLeaks(JSON.stringify(prepaidUnread.items));

  const noEnv = await withStripeEnv(null, { STRIPE_PRICE_PRO: undefined }, () => runBillingConfigCheck());
  assert.equal(itemOf(noEnv.items, "stripe_price_pro").status, "not_configured");

  const unread = await withStripeEnv(
    stripeMock({ priceThrows: [LEAK_PRICE_PRO] }),
    { STRIPE_SECRET_KEY: LEAK_KEY, STRIPE_PRICE_PRO: LEAK_PRICE_PRO },
    () => runBillingConfigCheck(),
  );
  assert.equal(itemOf(unread.items, "stripe_price_pro").status, "unread");
});

test("matrix: webhook missing, disabled, duplicate, events_missing, unread, pagination", async () => {
  const baseEnv = {
    STRIPE_SECRET_KEY: LEAK_KEY,
    STRIPE_PRICE_PRO: LEAK_PRICE_PRO,
    STRIPE_PRICE_SCALE: LEAK_PRICE_SCALE,
    STRIPE_PRICE_PACK_5: LEAK_PRICE_PACK5,
    STRIPE_PRICE_PACK_20: LEAK_PRICE_PACK20,
    NEXT_PUBLIC_APP_URL: "https://example.test",
  };
  const prices = {
    [LEAK_PRICE_PRO]: subscriptionPrice("pro"),
    [LEAK_PRICE_SCALE]: subscriptionPrice("scale"),
    [LEAK_PRICE_PACK5]: prepaidPrice("pack5"),
    [LEAK_PRICE_PACK20]: prepaidPrice("pack20"),
  };
  const goodEndpoint = (extra?: Partial<Stripe.WebhookEndpoint>): Stripe.WebhookEndpoint =>
    ({
      id: "we_1",
      object: "webhook_endpoint",
      url: "https://example.test/api/billing/webhook",
      enabled_events: [...BILLING_WEBHOOK_EVENTS],
      status: "enabled",
      ...extra,
    }) as Stripe.WebhookEndpoint;

  const missing = await withStripeEnv(
    stripeMock({ prices, webhookEndpoints: [] }),
    baseEnv,
    () => runBillingConfigCheck(),
  );
  assert.equal(itemOf(missing.items, "stripe_webhook").reason, "missing");
  assert.equal(itemOf(missing.items, "stripe_webhook").status, "mismatch");
  assert.equal(missing.allOk, false);

  const disabled = await withStripeEnv(
    stripeMock({ prices, webhookEndpoints: [goodEndpoint({ status: "disabled" })] }),
    baseEnv,
    () => runBillingConfigCheck(),
  );
  assert.equal(itemOf(disabled.items, "stripe_webhook").reason, "disabled");
  assert.equal(itemOf(disabled.items, "stripe_webhook").status, "mismatch");
  assert.equal(disabled.allOk, false);

  const duplicate = await withStripeEnv(
    stripeMock({
      prices,
      webhookEndpoints: [goodEndpoint({ id: "we_a" }), goodEndpoint({ id: "we_b" })],
    }),
    baseEnv,
    () => runBillingConfigCheck(),
  );
  assert.equal(itemOf(duplicate.items, "stripe_webhook").reason, "duplicate");
  assert.equal(itemOf(duplicate.items, "stripe_webhook").status, "mismatch");
  assert.equal(duplicate.allOk, false);

  const eventsMissing = await withStripeEnv(
    stripeMock({
      prices,
      webhookEndpoints: [goodEndpoint({ enabled_events: ["checkout.session.completed"] })],
    }),
    baseEnv,
    () => runBillingConfigCheck(),
  );
  assert.equal(itemOf(eventsMissing.items, "stripe_webhook").reason, "events_missing");
  assert.equal(itemOf(eventsMissing.items, "stripe_webhook").status, "mismatch");
  assert.equal(eventsMissing.allOk, false);

  const star = await withStripeEnv(
    stripeMock({
      prices,
      webhookEndpoints: [goodEndpoint({ enabled_events: ["*"] })],
    }),
    baseEnv,
    () => runBillingConfigCheck(),
  );
  assert.equal(itemOf(star.items, "stripe_webhook").status, "ok");

  const extra = await withStripeEnv(
    stripeMock({
      prices,
      webhookEndpoints: [
        goodEndpoint({ enabled_events: [...BILLING_WEBHOOK_EVENTS, "invoice.paid"] }),
      ],
    }),
    baseEnv,
    () => runBillingConfigCheck(),
  );
  assert.equal(itemOf(extra.items, "stripe_webhook").status, "ok");

  const noUrl = await withStripeEnv(
    stripeMock({
      prices,
      webhookEndpoints: [goodEndpoint()],
    }),
    { ...baseEnv, NEXT_PUBLIC_APP_URL: undefined },
    () => runBillingConfigCheck(),
  );
  assert.equal(itemOf(noUrl.items, "stripe_webhook").status, "not_configured");
  assert.equal(noUrl.allOk, false);

  const noClient = await withStripeEnv(
    null,
    {
      STRIPE_SECRET_KEY: undefined,
      STRIPE_PRICE_PRO: LEAK_PRICE_PRO,
      STRIPE_PRICE_SCALE: LEAK_PRICE_SCALE,
      STRIPE_PRICE_PACK_5: LEAK_PRICE_PACK5,
      STRIPE_PRICE_PACK_20: LEAK_PRICE_PACK20,
      NEXT_PUBLIC_APP_URL: "https://example.test",
    },
    () => runBillingConfigCheck(),
  );
  assert.equal(itemOf(noClient.items, "stripe_secret_key").status, "not_configured");
  for (const name of [
    "stripe_price_pro",
    "stripe_price_scale",
    "stripe_price_prepaid_pack5",
    "stripe_price_prepaid_pack20",
    "stripe_webhook",
  ]) {
    assert.equal(itemOf(noClient.items, name).status, "unread", name);
  }
  assert.equal(noClient.allOk, false);

  const unread = await withStripeEnv(
    stripeMock({ prices, webhookListThrows: true }),
    baseEnv,
    () => runBillingConfigCheck(),
  );
  assert.equal(itemOf(unread.items, "stripe_webhook").status, "unread");

  const page1 = Array.from({ length: 100 }, (_, i) =>
    goodEndpoint({ id: `we_page_${i}`, url: `https://other-${i}.example/w` }),
  );
  const page2 = [goodEndpoint({ id: "we_final" })];
  const paged = await withStripeEnv(
    stripeMock({ prices, webhookPages: [page1, page2] }),
    baseEnv,
    () => runBillingConfigCheck(),
  );
  assert.equal(itemOf(paged.items, "stripe_webhook").status, "ok");

  const pageLimitUnread = await withStripeEnv(
    stripeMock({ prices, webhookAlwaysMore: true }),
    baseEnv,
    () => runBillingConfigCheck(),
  );
  assert.equal(itemOf(pageLimitUnread.items, "stripe_webhook").status, "unread");
  assert.equal(pageLimitUnread.allOk, false);
});

test("enabled webhook stays ok when a disabled twin remains", async () => {
  const url = "https://example.test/api/billing/webhook";
  const prices = {
    [LEAK_PRICE_PRO]: subscriptionPrice("pro"),
    [LEAK_PRICE_SCALE]: subscriptionPrice("scale"),
    [LEAK_PRICE_PACK5]: prepaidPrice("pack5"),
    [LEAK_PRICE_PACK20]: prepaidPrice("pack20"),
  };
  const env = {
    STRIPE_SECRET_KEY: LEAK_KEY,
    STRIPE_PRICE_PRO: LEAK_PRICE_PRO,
    STRIPE_PRICE_SCALE: LEAK_PRICE_SCALE,
    STRIPE_PRICE_PACK_5: LEAK_PRICE_PACK5,
    STRIPE_PRICE_PACK_20: LEAK_PRICE_PACK20,
    NEXT_PUBLIC_APP_URL: "https://example.test",
  };
  const ok = await withStripeEnv(
    stripeMock({
      prices,
      webhookEndpoints: [
        goodWebhookEndpoint(url),
        { ...goodWebhookEndpoint(url), id: "we_old", status: "disabled" } as Stripe.WebhookEndpoint,
      ],
    }),
    env,
    () => runBillingConfigCheck(),
  );
  assert.equal(itemOf(ok.items, "stripe_webhook").status, "ok");
  assert.equal(ok.allOk, true);
  assertNoLeaks(JSON.stringify(ok.items));

  const thin = await withStripeEnv(
    stripeMock({
      prices,
      webhookEndpoints: [
        goodWebhookEndpoint(url),
        {
          ...goodWebhookEndpoint(url),
          id: "we_old",
          status: "enabled",
          enabled_events: ["checkout.session.completed"],
        } as Stripe.WebhookEndpoint,
      ],
    }),
    env,
    () => runBillingConfigCheck(),
  );
  assert.equal(itemOf(thin.items, "stripe_webhook").status, "mismatch");
  assert.equal(itemOf(thin.items, "stripe_webhook").reason, "duplicate");
});

test("one stripe failure does not stop other items", async () => {
  const client = stripeMock({
    priceThrows: [LEAK_PRICE_PRO],
    prices: {
      [LEAK_PRICE_SCALE]: subscriptionPrice("scale"),
    },
  });
  const res = await withStripeEnv(
    client,
    {
      STRIPE_SECRET_KEY: LEAK_KEY,
      STRIPE_PRICE_PRO: LEAK_PRICE_PRO,
      STRIPE_PRICE_SCALE: LEAK_PRICE_SCALE,
      STRIPE_PRICE_PACK_5: undefined,
      STRIPE_PRICE_PACK_20: undefined,
      NEXT_PUBLIC_APP_URL: undefined,
    },
    () => runBillingConfigCheck(),
  );
  assert.equal(itemOf(res.items, "stripe_price_pro").status, "unread");
  assert.equal(itemOf(res.items, "stripe_price_scale").status, "ok");
  assert.equal(itemOf(res.items, "stripe_price_prepaid_pack5").status, "not_configured");
});

test("cron route: 403 without auth does not call stripe", async () => {
  const { GET } = await import("@/app/api/cron/billing-config-check/route");
  let stripeCalled = false;
  await withStripeEnv(
    {
      prices: {
        retrieve: async () => {
          stripeCalled = true;
          throw new Error("should_not_run");
        },
      },
      webhookEndpoints: {
        list: async () => {
          stripeCalled = true;
          throw new Error("should_not_run");
        },
      },
    } as unknown as Stripe,
    {
      CRON_SECRET: "billing-config-cron-secret",
      STRIPE_SECRET_KEY: LEAK_KEY,
      STRIPE_PRICE_PRO: LEAK_PRICE_PRO,
      STRIPE_PRICE_SCALE: LEAK_PRICE_SCALE,
      STRIPE_PRICE_PACK_5: LEAK_PRICE_PACK5,
      STRIPE_PRICE_PACK_20: LEAK_PRICE_PACK20,
      NEXT_PUBLIC_APP_URL: "https://example.test",
    },
    async () => {
      const res = await GET(new NextRequest("http://localhost/api/cron/billing-config-check"));
      assert.equal(res.status, 403);
    },
  );
  assert.equal(stripeCalled, false);
});

test("cron route: 200 when all ok and 500 when mismatch", async () => {
  const { GET } = await import("@/app/api/cron/billing-config-check/route");

  const okClient = stripeMock({
    prices: {
      [LEAK_PRICE_PRO]: subscriptionPrice("pro"),
      [LEAK_PRICE_SCALE]: subscriptionPrice("scale"),
      [LEAK_PRICE_PACK5]: prepaidPrice("pack5"),
      [LEAK_PRICE_PACK20]: prepaidPrice("pack20"),
    },
    webhookEndpoints: [
      goodWebhookEndpoint("https://example.test/api/billing/webhook"),
    ],
  });

  const logs: string[] = [];
  const origLog = console.log;
  const origErr = console.error;
  console.log = (...args: unknown[]) => logs.push(args.map(String).join(" "));
  console.error = (...args: unknown[]) => logs.push(args.map(String).join(" "));

  try {
    const okRes = await withStripeEnv(
      okClient,
      {
        CRON_SECRET: "billing-config-cron-secret",
        STRIPE_SECRET_KEY: LEAK_KEY,
        STRIPE_PRICE_PRO: LEAK_PRICE_PRO,
        STRIPE_PRICE_SCALE: LEAK_PRICE_SCALE,
        STRIPE_PRICE_PACK_5: LEAK_PRICE_PACK5,
        STRIPE_PRICE_PACK_20: LEAK_PRICE_PACK20,
        NEXT_PUBLIC_APP_URL: "https://example.test",
      },
      async () =>
        GET(
          new NextRequest("http://localhost/api/cron/billing-config-check", {
            headers: { authorization: "Bearer billing-config-cron-secret" },
          }),
        ),
    );
    assert.equal(okRes.status, 200);
    const okBody = await okRes.json();
    assert.equal(okBody.ok, true);
    assertNoLeaks(JSON.stringify(okBody));
    assert.ok(logs.some((l) => l.includes("stripe_secret_key") && l.includes("ok")));

    const badRes = await withStripeEnv(
      stripeMock({ prices: {}, webhookEndpoints: [] }),
      {
        CRON_SECRET: "billing-config-cron-secret",
        STRIPE_SECRET_KEY: "sk_test_route",
        STRIPE_PRICE_PRO: LEAK_PRICE_PRO,
        NEXT_PUBLIC_APP_URL: "https://example.test",
      },
      async () =>
        GET(
          new NextRequest("http://localhost/api/cron/billing-config-check", {
            headers: { authorization: "Bearer billing-config-cron-secret" },
          }),
        ),
    );
    assert.equal(badRes.status, 500);
    const badBody = await badRes.json();
    assert.equal(badBody.ok, false);
    assertNoLeaks(JSON.stringify(badBody));
    assertNoLeaks(logs.join("\n"));
  } finally {
    console.log = origLog;
    console.error = origErr;
  }
});

function goodWebhookEndpoint(url: string): Stripe.WebhookEndpoint {
  return {
    id: "we_ok",
    object: "webhook_endpoint",
    url,
    enabled_events: [...BILLING_WEBHOOK_EVENTS],
    status: "enabled",
  } as Stripe.WebhookEndpoint;
}

test("vercel.json runs billing-config-check once a day", () => {
  const vercel = JSON.parse(readFileSync("vercel.json", "utf8")) as {
    crons: { path: string; schedule: string }[];
  };
  const mine = vercel.crons.filter((c) => c.path === "/api/cron/billing-config-check");
  assert.deepEqual(mine, [{ path: "/api/cron/billing-config-check", schedule: "35 1 * * *" }]);
  assert.ok(vercel.crons.length <= 100);
});