// Prepaid packs through the real Stripe webhook route (signed events, test DB).
// TEST_DATABASE_URL required — run via npm run test:db.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import Stripe from "stripe";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("prepaid webhook DB (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.STRIPE_PRICE_PACK_5 = "price_pack5_test";
  process.env.STRIPE_PRICE_PACK_20 = "price_pack20_test";
  process.env.STRIPE_SECRET_KEY = "sk_test_x";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test_prepaid";

  async function setup() {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    const ddl = readFileSync(join(process.cwd(), "scripts/sql/2026-11-30-prepaid-credits.sql"), "utf8");
    await db.execute(sql.raw(ddl));
    return { db, sql };
  }

  function rowsOf<T>(raw: unknown): T[] {
    return (Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows ?? []) as T[];
  }

  async function seedSubscribedAccount() {
    const { db, sql } = await setup();
    const userId = randomUUID();
    await db.execute(sql`
      INSERT INTO accounts (id, email, plan, stripe_customer_id, stripe_subscription_id)
      VALUES (${userId}::uuid, ${`wh-${userId.slice(0, 8)}@example.com`}, 'pro', ${`cus_${userId.slice(0, 8)}`}, 'sub_existing')
    `);
    return { db, sql, userId };
  }

  async function post(session: Record<string, unknown>, type = "checkout.session.completed") {
    const { POST } = await import("@/app/api/billing/webhook/route");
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
    // The route only reads text() and headers, which a plain Request provides.
    return POST(req as never);
  }

  function session(userId: string, overrides: Record<string, unknown> = {}) {
    return {
      id: `cs_test_${randomUUID()}`,
      object: "checkout.session",
      mode: "payment",
      payment_status: "paid",
      customer: `cus_${userId.slice(0, 8)}`,
      subscription: null,
      metadata: { kind: "prepaid", pack: "pack5", accountId: userId },
      ...overrides,
    };
  }

  async function creditsOf(db: Awaited<ReturnType<typeof setup>>["db"], sql: Awaited<ReturnType<typeof setup>>["sql"], userId: string) {
    const raw = await db.execute(sql`SELECT COALESCE(SUM(remaining),0)::int AS n FROM prepaid_credits WHERE user_id = ${userId}::uuid`);
    return rowsOf<{ n: number }>(raw)[0]?.n ?? 0;
  }

  test("a paid one-time session grants credits by Price ID and keeps the subscription ID", async () => {
    const { db, sql, userId } = await seedSubscribedAccount();
    const { __setPrepaidLineItemPriceForTests } = await import("@/lib/billing/prepaid-webhook");
    __setPrepaidLineItemPriceForTests(async () => "price_pack20_test");

    // metadata says pack5, the Price says pack20: the Price wins.
    const s = session(userId);
    const res = await post(s);
    assert.equal(res.status, 200);
    assert.equal(await creditsOf(db, sql, userId), 11_000);

    const acc = rowsOf<{ stripe_subscription_id: string | null; plan: string }>(
      await db.execute(sql`SELECT stripe_subscription_id, plan FROM accounts WHERE id = ${userId}::uuid`),
    )[0];
    assert.equal(acc.stripe_subscription_id, "sub_existing");
    assert.equal(acc.plan, "pro");

    // Stripe retries the same event: no second grant.
    const again = await post(s);
    assert.equal(again.status, 200);
    assert.equal(await creditsOf(db, sql, userId), 11_000);
    __setPrepaidLineItemPriceForTests(null);
  });

  test("unknown Price and unpaid sessions grant nothing", async () => {
    const { db, sql, userId } = await seedSubscribedAccount();
    const { __setPrepaidLineItemPriceForTests } = await import("@/lib/billing/prepaid-webhook");
    __setPrepaidLineItemPriceForTests(async () => "price_someone_else");
    // 2026-12-23 監査 低8: 払われたのに price が設定と合わない時、200 では Stripe が送り直さず、回数が消えていた。
    const paid = session(userId);
    assert.equal((await post(paid)).status, 500);
    assert.equal(await creditsOf(db, sql, userId), 0);
    // 設定を直した後の送り直しで付く。もう一度届いても二重に付かない。
    __setPrepaidLineItemPriceForTests(async () => "price_pack5_test");
    assert.equal((await post(paid)).status, 200);
    assert.equal((await post(paid)).status, 200);
    assert.equal(await creditsOf(db, sql, userId), 2_500);

    __setPrepaidLineItemPriceForTests(async () => "price_pack5_test");
    assert.equal((await post(session(userId, { payment_status: "unpaid" }))).status, 200);
    assert.equal(await creditsOf(db, sql, userId), 2_500);

    // Delayed payment methods settle later through async_payment_succeeded.
    assert.equal((await post(session(userId), "checkout.session.async_payment_succeeded")).status, 200);
    assert.equal(await creditsOf(db, sql, userId), 5_000);
    __setPrepaidLineItemPriceForTests(null);
  });
}
