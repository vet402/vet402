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
      proPaymentInFlight: async () => false,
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

  // USDC の期間を付ける本番の口は3つ。どれも既定の台帳のまま呼び、付与の後にカードの画面が閉じることを見る。
  const openPage = (id: string): GuardCheckoutSession =>
    ({ id, url: `https://checkout.stripe.test/${id}`, status: "open", mode: "subscription", created: 1, customer: null, subscription: null, metadata: { plan: "pro" } });

  async function paidButNotGranted(userId: string) {
    const { signAuthorization, headerFor } = await import("./helpers/pro-usdc-fakes");
    const { authHash, authorizationKey } = await import("@/lib/payments/core/identity");
    const { createPgPaymentStore } = await import("@/lib/payments/core/store-pg");
    const { PRO_USDC_PAY_TO, PRO_USDC_PRICE_ATOMIC } = await import("@/lib/billing/pro-usdc-plan");
    const { getDb } = await import("@/lib/db/client");
    const { privateKeyToAccount, generatePrivateKey } = await import("viem/accounts");
    const nowSec = Math.floor(Date.now() / 1000);
    const nonce = `0x${randomUUID().replaceAll("-", "").repeat(2)}` as `0x${string}`;
    const signed = await signAuthorization({ nonce, validAfter: nowSec - 60, validBefore: nowSec + 600, account: privateKeyToAccount(generatePrivateKey()) });
    const auth = (signed.payload.payload as { authorization: Parameters<typeof authHash>[0] }).authorization;
    const key = authorizationKey("eip155:8453", auth);
    const inserted = await createPgPaymentStore(getDb() as never).insertFirstSightSettled(
      {
        ...key, authHash: authHash(auth), payTo: PRO_USDC_PAY_TO.toLowerCase(), asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        valueAtomic: PRO_USDC_PRICE_ATOMIC, validAfter: signed.validAfter, validBefore: signed.validBefore,
        product: "pro_usdc", bindingKind: "account", bindingValue: userId,
      },
      { tx: nonce, ledger: { rail: "x402", payer: key.payer, route: "pro:usdc-30d", isOwnWallet: false } },
    );
    assert.equal(inserted, true);
    return { header: headerFor(signed), payer: key.payer };
  }

  for (const entry of ["keyed", "keyless", "cron"] as const) {
    test(`USDC の期間が付くと、開いたカードの画面が閉じる（本番の台帳・${entry}）`, async () => {
      const { db, sql, userId, customerId } = await seedAccount("free", null);
      const { header, payer } = await paidButNotGranted(userId);
      const state: MockBillingState = { customerId, subscriptions: [], sessions: [openPage("cs_1"), openPage("cs_2")] };
      const { __setStripeForTests } = await import("@/lib/billing/stripe");
      __setStripeForTests(stripeMock(state));
      try {
        if (entry === "keyed") {
          const { handleProUsdc } = await import("@/lib/billing/pro-usdc-handler");
          const res = await handleProUsdc(new NextRequest("http://localhost/api/v1/billing/pro/usdc", { method: "POST" }), {
            authenticate: (async () => ({ ok: true, ctx: { ownerId: userId, apiKeyId: randomUUID() } })) as never,
            resolver: null,
          });
          assert.equal(res.status, 200, await res.clone().text());
        } else if (entry === "keyless") {
          await db.execute(sql`INSERT INTO pro_keyless_wallets (payer, account_id) VALUES (${payer}, ${userId}::uuid)`);
          const { handleProKeylessHttp } = await import("@/lib/billing/pro-keyless-handler");
          const res = await handleProKeylessHttp(
            new NextRequest("http://localhost/api/v1/billing/pro/keyless", { method: "POST", headers: { "PAYMENT-SIGNATURE": header } }),
          );
          assert.equal(res.status, 200, await res.clone().text());
        } else {
          process.env.CRON_SECRET = "test-cron";
          const { handleProOpenCron } = await import("@/app/api/cron/pro-open-rows/route");
          const res = await handleProOpenCron(
            new NextRequest("http://localhost/api/cron/pro-open-rows", { headers: { authorization: "Bearer test-cron" } }),
            { acquireLease: (async () => ({ acquired: true, release: async () => {} })) as never, resolver: { resolve: async () => ({ kind: "unknown" }) } as never },
          );
          assert.ok(res.status === 200 || res.status === 500, String(res.status));
        }
        const row = rowsOf<{ pro_until: unknown }>(await db.execute(sql`SELECT pro_until FROM accounts WHERE id = ${userId}::uuid`))[0];
        assert.ok(row?.pro_until, "期間が付いている");
        assert.deepEqual(state.sessions.map((s) => s.status), ["expired", "expired"]);
      } finally {
        __setStripeForTests(null);
      }
    });
  }

  const proSub = (id: string, created = 1): GuardSubscription => ({ id, status: "active", created, items: { data: [{ price: { id: "price_pro_test" } }] } });
  const completed = (userId: string, customerId: string, subscription: string) => ({
    id: `cs_${randomUUID()}`, object: "checkout.session", mode: "subscription", payment_status: "paid", customer: customerId, subscription,
    metadata: { accountId: userId, plan: "pro" },
  });
  const deleted = (customerId: string, id: string) => ({ id, object: "subscription", customer: customerId, status: "canceled", items: { data: [] } });

  async function hook(client: Stripe, object: Record<string, unknown>, type?: string) {
    const lines: { status: number; log: string } = { status: 0, log: "" };
    const { __setStripeForTests } = await import("@/lib/billing/stripe");
    const out: string[] = [];
    const original = console.error;
    console.error = (...a: unknown[]) => void out.push(a.map(String).join(" "));
    __setStripeForTests(client);
    try {
      lines.status = (await postWebhook(object, type)).res.status;
    } finally {
      console.error = original;
      __setStripeForTests(null);
    }
    lines.log = out.join("\n");
    return lines;
  }
  async function readBilling(userId: string) {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    return rowsOf<Record<string, unknown>>(
      await getDb()!.execute(sql`
        SELECT a.plan, a.stripe_customer_id AS customer, a.stripe_subscription_id AS subscription,
               (SELECT string_agg(k.plan, ',') FROM api_keys k WHERE k.user_id = a.id) AS keys
        FROM accounts a WHERE a.id = ${userId}::uuid`),
    )[0];
  }
  async function addKey(userId: string, plan = "free") {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    await getDb()!.execute(sql`INSERT INTO api_keys (user_id, key_hash, plan) VALUES (${userId}::uuid, ${randomUUID()}, ${plan})`);
  }
  async function giveTerm(userId: string) {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    await getDb()!.execute(sql`UPDATE accounts SET plan = 'pro', pro_until = now() + interval '30 days' WHERE id = ${userId}::uuid`);
    await getDb()!.execute(sql`UPDATE api_keys SET plan = 'pro' WHERE user_id = ${userId}::uuid`);
  }

  test("webhook: 口座と鍵のプラン・customer・契約番号がそろって書かれ、同じ知らせが2回来ても変わらない", async () => {
    const { userId, customerId } = await seedAccount("free", null);
    await addKey(userId);
    const client = stripeMock({ customerId, subscriptions: [proSub("sub_1")], sessions: [] });
    const want = { plan: "pro", customer: customerId, subscription: "sub_1", keys: "pro" };
    const event = completed(userId, customerId, "sub_1");
    for (let i = 0; i < 2; i++) {
      const out = await hook(client, event);
      assert.deepEqual(out, { status: 200, log: "" });
      assert.deepEqual(await readBilling(userId), want);
    }
  });

  test("webhook: 新しい契約の完了と古い契約の終わりは、どちらの順でも同じ結果になる", async () => {
    for (const order of [["completed", "deleted"], ["deleted", "completed"]]) {
      const { userId, customerId } = await seedAccount("pro", "sub_old");
      await addKey(userId, "pro");
      const client = stripeMock({ customerId, subscriptions: [proSub("sub_new", 2)], sessions: [] });
      for (const kind of order) {
        const out =
          kind === "completed"
            ? await hook(client, completed(userId, customerId, "sub_new"))
            : await hook(client, deleted(customerId, "sub_old"), "customer.subscription.deleted");
        assert.equal(out.status, 200);
      }
      assert.deepEqual(await readBilling(userId), { plan: "pro", customer: customerId, subscription: "sub_new", keys: "pro" });
    }
  });

  test("webhook: 生きた契約が2本 → プランを保ち、番号は古い方、billing_two_subscriptions を残す", async () => {
    const { userId, customerId } = await seedAccount("pro", "sub_primary");
    await addKey(userId, "pro");
    const out = await hook(
      stripeMock({ customerId, subscriptions: [proSub("sub_primary", 1), proSub("sub_newer", 2)], sessions: [] }),
      completed(userId, customerId, "sub_newer"),
    );
    assert.equal(out.status, 200);
    assert.match(out.log, new RegExp(`billing_two_subscriptions.*${userId}`, "s"));
    assert.deepEqual(await readBilling(userId), { plan: "pro", customer: customerId, subscription: "sub_primary", keys: "pro" });
  });

  test("webhook: 生きた契約と USDC の期間が重なったら billing_card_and_usdc を残す", async () => {
    const { userId, customerId } = await seedAccount("free", null);
    await giveTerm(userId);
    const out = await hook(stripeMock({ customerId, subscriptions: [proSub("sub_1")], sessions: [] }), completed(userId, customerId, "sub_1"));
    assert.equal(out.status, 200);
    assert.match(out.log, new RegExp(`billing_card_and_usdc.*${userId}.*sub_1`, "s"));
  });

  test("webhook: Stripe を読む間に USDC の期間が付いても、口座も鍵も free に戻さない", async () => {
    const { userId, customerId } = await seedAccount("free", "sub_old");
    await addKey(userId);
    const client = stripeMock({ customerId, subscriptions: [], sessions: [] });
    // 終わった契約も Stripe から番号で読める。一覧が空の時は、その番号の状態を見てから決める。
    (client.subscriptions as unknown as { retrieve: () => Promise<unknown> }).retrieve = async () => ({ ...proSub("sub_old"), status: "canceled" });
    let reads = 0;
    (client.subscriptions as unknown as { list: () => Promise<unknown> }).list = async () => {
      if (++reads === 1) await giveTerm(userId);
      return { data: [], has_more: false };
    };
    const out = await hook(client, deleted(customerId, "sub_old"), "customer.subscription.deleted");
    assert.equal(out.status, 200);
    assert.deepEqual(await readBilling(userId), { plan: "pro", customer: customerId, subscription: null, keys: "pro" });
  });

  test("applyAccountBilling: 期間が残る口座には free を書かず、期間が切れていれば書く。口座が無ければ throw", async () => {
    const { db, sql, userId, customerId } = await seedAccount("free", null);
    await addKey(userId);
    await giveTerm(userId);
    const { applyAccountBilling } = await import("@/lib/db/accounts");
    const free = { plan: "free", stripeCustomerId: customerId, stripeSubscriptionId: null };
    const kept = await applyAccountBilling(userId, free);
    assert.equal(kept.plan, "pro");
    assert.ok(kept.proUntil && kept.proUntil.getTime() > Date.now());
    assert.equal((await readBilling(userId))?.keys, "pro");
    await db.execute(sql`UPDATE accounts SET pro_until = now() - interval '1 second' WHERE id = ${userId}::uuid`);
    assert.equal((await applyAccountBilling(userId, free)).plan, "free");
    assert.deepEqual(await readBilling(userId), { plan: "free", customer: customerId, subscription: null, keys: "free" });
    await assert.rejects(applyAccountBilling(randomUUID(), free), /account not found/);
  });

  test("webhook: 先に読んだ古い一覧で、後から分かった生きた契約を消さない", async () => {
    const { userId, customerId } = await seedAccount("free", null);
    await addKey(userId);
    const client = stripeMock({ customerId, subscriptions: [], sessions: [] });
    let reads = 0;
    (client.subscriptions as unknown as { list: () => Promise<unknown> }).list = async () => ({
      data: ++reads === 1 ? [] : [proSub("sub_new")],
      has_more: false,
    });
    // Stripe は、終わった契約も番号で読める。
    (client.subscriptions as unknown as { retrieve: (id: string) => Promise<unknown> }).retrieve = async (id) => ({ ...proSub(id), status: "canceled" });
    const out = await hook(client, deleted(customerId, "sub_old"), "customer.subscription.deleted");
    assert.equal(out.status, 200);
    assert.deepEqual(await readBilling(userId), { plan: "pro", customer: customerId, subscription: "sub_new", keys: "pro" });
  });

  test("webhook: 一覧が変わり続ける・払われたのに口座が無い → 500 と記録（Stripe が送り直す）", async () => {
    const { db, sql, userId, customerId } = await seedAccount("free", null);
    const client = stripeMock({ customerId, subscriptions: [], sessions: [] });
    let reads = 0;
    (client.subscriptions as unknown as { list: () => Promise<unknown> }).list = async () => ({ data: [proSub(`sub_${++reads}`)], has_more: false });
    const moving = await hook(client, completed(userId, customerId, "sub_1"));
    assert.equal(moving.status, 500);
    assert.match(moving.log, /billing_webhook_not_settled/);
    const kept = rowsOf<{ plan: string; stripe_subscription_id: string | null }>(
      await db.execute(sql`SELECT plan, stripe_subscription_id FROM accounts WHERE id = ${userId}::uuid`),
    )[0];
    assert.deepEqual([kept?.plan, kept?.stripe_subscription_id], ["free", null]);

    const nobody = await hook(stripeMock({ customerId: "cus_none", subscriptions: [proSub("sub_1")], sessions: [] }), completed(randomUUID(), `cus_${randomUUID()}`, "sub_1"));
    assert.equal(nobody.status, 500);
    assert.match(nobody.log, /billing_account_not_found/);
  });

  // 口座に残した契約番号と、Stripe の一覧が食い違う時（一覧は遅れて空になりうる）。
  const listEmptyRetrieve = (customerId: string, retrieve: () => Promise<GuardSubscription>) => {
    const client = stripeMock({ customerId, subscriptions: [], sessions: [] });
    (client.subscriptions as unknown as { retrieve: () => Promise<unknown> }).retrieve = retrieve;
    return client;
  };

  test("webhook: 手で付けた Pro は、顧客番号が付き、契約の一覧が空でも pro のまま", async () => {
    const { userId, customerId } = await seedAccount("pro", null);
    await addKey(userId, "pro");
    const ended = stripeMock({ customerId, subscriptions: [], sessions: [] });
    (ended.subscriptions as unknown as { retrieve: () => Promise<unknown> }).retrieve = async () => ({ ...proSub("sub_gone"), status: "canceled" });
    const out = await hook(ended, completed(userId, customerId, "sub_gone"));
    assert.equal(out.status, 200);
    assert.deepEqual(await readBilling(userId), { plan: "pro", customer: customerId, subscription: null, keys: "pro" });
    // 今のイベントの契約が読めない時は、Stripe に送り直してもらう。プランと鍵はそのまま。
    const unread = await hook(stripeMock({ customerId, subscriptions: [], sessions: [] }), completed(userId, customerId, "sub_gone"));
    assert.equal(unread.status, 500);
    assert.deepEqual(await readBilling(userId), { plan: "pro", customer: customerId, subscription: null, keys: "pro" });
  });

  test("webhook: 一覧が空でも、口座の契約が生きていれば free にしない。終わっていれば free、読めなければ書かずに 500", async () => {
    const cases: [string, () => Promise<GuardSubscription>, number, { plan: string; subscription: string | null; keys: string }][] = [
      ["生きている", async () => proSub("sub_keep"), 200, { plan: "pro", subscription: "sub_keep", keys: "pro" }],
      ["終わった", async () => ({ ...proSub("sub_keep"), status: "canceled" }), 200, { plan: "free", subscription: null, keys: "free" }],
      ["読めない", async () => { throw new Error("stripe down"); }, 500, { plan: "pro", subscription: "sub_keep", keys: "pro" }],
    ];
    for (const [name, retrieve, status, want] of cases) {
      const { userId, customerId } = await seedAccount("pro", "sub_keep");
      await addKey(userId, "pro");
      const out = await hook(listEmptyRetrieve(customerId, retrieve), deleted(customerId, "sub_keep"), "customer.subscription.deleted");
      assert.equal(out.status, status, name);
      assert.deepEqual(await readBilling(userId), { ...want, customer: customerId }, name);
    }
  });

  for (const type of ["customer.subscription.updated", "invoice.payment_failed"] as const) {
    test(`webhook（${type}）: 一覧にまだ無い今のイベントの契約も、番号で読んでから決める`, async () => {
      const event = (customerId: string) =>
        type === "invoice.payment_failed"
          ? { id: `in_${randomUUID()}`, object: "invoice", customer: customerId, parent: { subscription_details: { subscription: "sub_new" } } }
          : { ...proSub("sub_new"), object: "subscription", customer: customerId };
      for (const stored of [null, "sub_old"]) {
        const { userId, customerId } = await seedAccount("free", stored);
        await addKey(userId, "free");
        const client = stripeMock({ customerId, subscriptions: [], sessions: [] });
        const subs = client.subscriptions as unknown as { retrieve: (id: string) => Promise<unknown> };
        subs.retrieve = async (id) => {
          if (id === "sub_new") throw new Error("stripe down");
          return { ...proSub(id), status: "canceled" };
        };
        assert.equal((await hook(client, event(customerId), type)).status, 500, `${stored}: 読めない`);
        assert.deepEqual(await readBilling(userId), { plan: "free", customer: customerId, subscription: stored, keys: "free" });
        subs.retrieve = async (id) => (id === "sub_new" ? proSub(id) : { ...proSub(id), status: "canceled" });
        assert.equal((await hook(client, event(customerId), type)).status, 200, `${stored}: 読めた`);
        assert.deepEqual(await readBilling(userId), { plan: "pro", customer: customerId, subscription: "sub_new", keys: "pro" });
      }
    });
  }

  test("webhook: Pro でも Scale でもない価格の契約 → 口座を変えずに 500 と記録", async () => {
    const { userId, customerId } = await seedAccount("pro", "sub_odd");
    await addKey(userId, "pro");
    const odd = { ...proSub("sub_odd"), items: { data: [{ price: { id: "price_somewhere_else" } }] } };
    const out = await hook(stripeMock({ customerId, subscriptions: [odd], sessions: [] }), completed(userId, customerId, "sub_odd"));
    assert.equal(out.status, 500);
    assert.match(out.log, /billing_price_unknown/);
    assert.deepEqual(await readBilling(userId), { plan: "pro", customer: customerId, subscription: "sub_odd", keys: "pro" });
  });
}
