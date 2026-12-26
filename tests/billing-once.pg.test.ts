// billing-once: webhook と checkout POST を Postgres と Stripe の写しで確かめる。
// dropdb --if-exists vouch_bill; createdb -T vouch_test vouch_bill
// env -u DATABASE_URL TEST_DATABASE_URL=postgres://localhost/vouch_bill npx tsx --test --test-force-exit --test-concurrency=1 --test-timeout=120000 tests/billing-once.pg.test.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { NextRequest } from "next/server";
import Stripe from "stripe";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import type { GuardCheckoutSession, GuardSubscription } from "@/lib/billing/subscription-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("billing-once pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.STRIPE_PRICE_PRO = "price_pro_test";
  process.env.STRIPE_PRICE_SCALE = "price_scale_test";
  process.env.STRIPE_SECRET_KEY = "sk_test_billing_once";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_billing_once";
  process.env.NEXT_PUBLIC_APP_URL = "http://test.local";

  type MockBillingState = {
    customerId: string;
    subscriptions: GuardSubscription[];
    sessions: GuardCheckoutSession[];
    listThrows?: boolean;
  };

  function stripeMock(state: MockBillingState): Stripe {
    return {
      subscriptions: {
        list: async () => {
          if (state.listThrows) throw new Error("stripe_down");
          return { data: state.subscriptions, has_more: false };
        },
        retrieve: async (id: string) => {
          const s = state.subscriptions.find((x) => x.id === id);
          if (!s) throw new Error("missing");
          return s;
        },
      },
      checkout: {
        sessions: {
          list: async () => ({ data: state.sessions, has_more: false }),
          create: async () => {
            throw new Error("not_used_in_pg");
          },
          expire: async (id: string) => {
            const s = state.sessions.find((x) => x.id === id);
            if (!s) throw new Error("missing");
            s.status = "expired";
            return s;
          },
          retrieve: async (id: string) => {
            const s = state.sessions.find((x) => x.id === id);
            if (!s) throw new Error("missing");
            return s;
          },
        },
      },
      customers: { create: async () => ({ id: state.customerId }) },
    } as unknown as Stripe;
  }

  async function seedAccount(plan = "free", subId: string | null = null) {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    const userId = randomUUID();
    const customerId = `cus_${userId.slice(0, 8)}`;
    await db.execute(sql`
      INSERT INTO accounts (id, email, plan, stripe_customer_id, stripe_subscription_id)
      VALUES (${userId}::uuid, ${`bo-${userId.slice(0, 8)}@example.com`}, ${plan}, ${customerId}, ${subId})
    `);
    return { db, sql, userId, customerId };
  }

  function rowsOf<T>(raw: unknown): T[] {
    return (Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows ?? []) as T[];
  }

  async function postWebhook(session: Record<string, unknown>, type = "checkout.session.completed") {
    const { POST } = await import("@/app/api/billing/webhook/route");
    const { __setStripeForTests } = await import("@/lib/billing/stripe");
    const payload = JSON.stringify({
      id: `evt_${randomUUID()}`,
      object: "event",
      type,
      data: { object: session },
    });
    const header = Stripe.webhooks.generateTestHeaderString({
      payload,
      secret: process.env.STRIPE_WEBHOOK_SECRET!,
    });
    const req = new Request("http://localhost/api/billing/webhook", {
      method: "POST",
      headers: { "stripe-signature": header, "content-type": "application/json" },
      body: payload,
    });
    const res = await POST(req as never);
    return { res, __setStripeForTests };
  }

  after(async () => {
    const { __clearStripeForTests } = await import("@/lib/billing/stripe");
    __clearStripeForTests();
  });

  test("webhook checkout.session.completed で契約番号とプランが載る", async () => {
    const { db, sql, userId, customerId } = await seedAccount();
    const mockState: MockBillingState = {
      customerId,
      subscriptions: [
        {
          id: "sub_new",
          status: "active",
          created: 2,
          items: { data: [{ price: { id: "price_pro_test" } }] },
        },
      ],
      sessions: [],
    };
    const { __setStripeForTests } = await import("@/lib/billing/stripe");
    __setStripeForTests(stripeMock(mockState));

    const session = {
      id: `cs_${randomUUID()}`,
      object: "checkout.session",
      mode: "subscription",
      payment_status: "paid",
      customer: customerId,
      subscription: "sub_new",
      metadata: { accountId: userId, plan: "pro" },
    };
    const { res } = await postWebhook(session);
    assert.equal(res.status, 200);
    const row = rowsOf<{ plan: string; stripe_subscription_id: string | null }>(
      await db.execute(sql`SELECT plan, stripe_subscription_id FROM accounts WHERE id = ${userId}::uuid`),
    )[0];
    assert.equal(row?.plan, "pro");
    assert.equal(row?.stripe_subscription_id, "sub_new");
    __setStripeForTests(null);
  });

  test("webhook: 古い deleted のあとも生きた契約のプランを保つ", async () => {
    const { db, sql, userId, customerId } = await seedAccount("pro", "sub_live");
    const mockState: MockBillingState = {
      customerId,
      subscriptions: [
        {
          id: "sub_live",
          status: "active",
          created: 2,
          items: { data: [{ price: { id: "price_pro_test" } }] },
        },
      ],
      sessions: [],
    };
    const { __setStripeForTests } = await import("@/lib/billing/stripe");
    __setStripeForTests(stripeMock(mockState));

    const del = {
      id: "sub_old",
      object: "subscription",
      customer: customerId,
      status: "canceled",
      items: { data: [{ price: { id: "price_pro_test" } }] },
    };
    const payload = JSON.stringify({
      id: `evt_${randomUUID()}`,
      object: "event",
      type: "customer.subscription.deleted",
      data: { object: del },
    });
    const header = Stripe.webhooks.generateTestHeaderString({
      payload,
      secret: process.env.STRIPE_WEBHOOK_SECRET!,
    });
    const { POST } = await import("@/app/api/billing/webhook/route");
    const res = await POST(
      new Request("http://localhost/api/billing/webhook", {
        method: "POST",
        headers: { "stripe-signature": header, "content-type": "application/json" },
        body: payload,
      }) as never,
    );
    assert.equal(res.status, 200);
    const row = rowsOf<{ plan: string; stripe_subscription_id: string | null }>(
      await db.execute(sql`SELECT plan, stripe_subscription_id FROM accounts WHERE id = ${userId}::uuid`),
    )[0];
    assert.equal(row?.plan, "pro");
    assert.equal(row?.stripe_subscription_id, "sub_live");
    __setStripeForTests(null);
  });

  test("webhook: Stripe 一覧が読めないと 500 で DB は変わらない", async () => {
    const { db, sql, userId, customerId } = await seedAccount("free", null);
    const before = rowsOf<{ plan: string; stripe_subscription_id: string | null }>(
      await db.execute(sql`SELECT plan, stripe_subscription_id FROM accounts WHERE id = ${userId}::uuid`),
    )[0];
    const mockState: MockBillingState = {
      customerId,
      subscriptions: [],
      sessions: [],
      listThrows: true,
    };
    const { __setStripeForTests } = await import("@/lib/billing/stripe");
    __setStripeForTests(stripeMock(mockState));
    const session = {
      id: `cs_${randomUUID()}`,
      object: "checkout.session",
      mode: "subscription",
      payment_status: "paid",
      customer: customerId,
      subscription: "sub_x",
      metadata: { accountId: userId, plan: "pro" },
    };
    const { res } = await postWebhook(session);
    assert.equal(res.status, 500);
    const after = rowsOf<{ plan: string; stripe_subscription_id: string | null }>(
      await db.execute(sql`SELECT plan, stripe_subscription_id FROM accounts WHERE id = ${userId}::uuid`),
    )[0];
    assert.deepEqual(after, before);
    __setStripeForTests(null);
  });

  test("webhook: 一覧が読めないとき stripe_subscription_id は前と同じ", async () => {
    const { db, sql, userId, customerId } = await seedAccount("pro", "sub_keep");
    const before = rowsOf<{ stripe_subscription_id: string | null }>(
      await db.execute(sql`SELECT stripe_subscription_id FROM accounts WHERE id = ${userId}::uuid`),
    )[0];
    const mockState: MockBillingState = {
      customerId,
      subscriptions: [{ id: "sub_keep", status: "active", created: 1, items: { data: [{ price: { id: "price_pro_test" } }] } }],
      sessions: [],
      listThrows: true,
    };
    const { __setStripeForTests } = await import("@/lib/billing/stripe");
    __setStripeForTests(stripeMock(mockState));
    const session = {
      id: `cs_${randomUUID()}`,
      object: "checkout.session",
      mode: "subscription",
      payment_status: "paid",
      customer: customerId,
      subscription: "sub_other",
      metadata: { accountId: userId, plan: "pro" },
    };
    const { res } = await postWebhook(session);
    assert.equal(res.status, 500);
    const after = rowsOf<{ stripe_subscription_id: string | null }>(
      await db.execute(sql`SELECT stripe_subscription_id FROM accounts WHERE id = ${userId}::uuid`),
    )[0];
    assert.equal(after?.stripe_subscription_id, before?.stripe_subscription_id);
    __setStripeForTests(null);
  });

  test("webhook: 契約番号は一覧の primary であって session の ID だけではない", async () => {
    const { db, sql, userId, customerId } = await seedAccount("pro", "sub_primary");
    const mockState: MockBillingState = {
      customerId,
      subscriptions: [
        {
          id: "sub_primary",
          status: "active",
          created: 1,
          items: { data: [{ price: { id: "price_pro_test" } }] },
        },
        {
          id: "sub_newer",
          status: "active",
          created: 2,
          items: { data: [{ price: { id: "price_pro_test" } }] },
        },
      ],
      sessions: [],
    };
    const { __setStripeForTests } = await import("@/lib/billing/stripe");
    __setStripeForTests(stripeMock(mockState));
    const session = {
      id: `cs_${randomUUID()}`,
      object: "checkout.session",
      mode: "subscription",
      payment_status: "paid",
      customer: customerId,
      subscription: "sub_newer",
      metadata: { accountId: userId, plan: "pro" },
    };
    const { res } = await postWebhook(session);
    assert.equal(res.status, 200);
    const row = rowsOf<{ stripe_subscription_id: string | null }>(
      await db.execute(sql`SELECT stripe_subscription_id FROM accounts WHERE id = ${userId}::uuid`),
    )[0];
    assert.equal(row?.stripe_subscription_id, "sub_primary");
    __setStripeForTests(null);
  });

  async function postCheckout(userId: string, state: MockBillingState, plan = "pro", create?: () => GuardCheckoutSession) {
    const { stripeReaderFromClient } = await import("@/lib/billing/subscription-guard");
    const { handleBillingCheckout } = await import("@/lib/billing/checkout-handler");
    const client = stripeMock(state);
    if (create) {
      (client.checkout.sessions as unknown as { create: () => Promise<unknown> }).create = async () => {
        const s = create();
        state.sessions.push(s);
        return s;
      };
    }
    const req = new NextRequest("http://localhost/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ plan }),
    });
    const res = await handleBillingCheckout(req, {
      authorize: (async () => ({ ok: true, ctx: { apiKeyId: "k", plan: "free" } })) as never,
      ownerUserId: async () => userId,
      reader: () => stripeReaderFromClient(client),
    });
    return { status: res.status, body: (await res.json()) as { error?: string; url?: string; detail?: string } };
  }

  const sub = (id: string, status: string, created = 1): GuardSubscription =>
    ({ id, status, created, items: { data: [{ price: { id: "price_pro_test" } }] } }) as GuardSubscription;

  test("checkout POST: unpaid → 409 update_payment_method", async () => {
    const { userId, customerId } = await seedAccount("free", null);
    const out = await postCheckout(userId, { customerId, subscriptions: [sub("sub_u", "unpaid")], sessions: [] });
    assert.equal(out.status, 409);
    assert.equal(out.body.error, "update_payment_method");
  });

  test("checkout POST: 払い終えて DB がまだの契約 → 409 subscription_payment_pending", async () => {
    const { userId, customerId } = await seedAccount("free", null);
    const out = await postCheckout(userId, { customerId, subscriptions: [sub("sub_a", "active")], sessions: [] });
    assert.equal(out.status, 409);
    assert.equal(out.body.error, "subscription_payment_pending");
    assert.match(out.body.detail ?? "", /You do not need to pay again/);
  });

  test("checkout POST: Stripe が読めない → 503 で画面を作らない", async () => {
    const { userId, customerId } = await seedAccount("free", null);
    let created = 0;
    const out = await postCheckout(userId, { customerId, subscriptions: [], sessions: [], listThrows: true }, "pro", () => {
      created++;
      throw new Error("must not create");
    });
    assert.equal(out.status, 503);
    assert.equal(out.body.error, "stripe_unreadable");
    assert.equal(created, 0);
  });

  test("checkout POST: 契約なし → 200 で url", async () => {
    const { userId, customerId } = await seedAccount("free", null);
    const out = await postCheckout(userId, { customerId, subscriptions: [], sessions: [] }, "pro", () =>
      ({
        id: "cs_new",
        mode: "subscription",
        status: "open",
        url: "https://checkout.stripe.test/cs_new",
        created: 5,
        subscription: null,
        metadata: { accountId: userId, plan: "pro" },
      }) as unknown as GuardCheckoutSession,
    );
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.equal(out.body.url, "https://checkout.stripe.test/cs_new");
  });
}
