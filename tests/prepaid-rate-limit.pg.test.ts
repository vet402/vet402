// Prepaid rate limits: monthly quota first, packs, expiry, concurrency, refund.
// TEST_DATABASE_URL required — run via npm run test:db.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("prepaid rate limit DB (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.STRIPE_PRICE_PACK_5 = "price_pack5_test";
  process.env.STRIPE_PRICE_PACK_20 = "price_pack20_test";
  process.env.STRIPE_SECRET_KEY = "sk_test_x";

  const FREE_LIMIT = 3_000;

  async function setup() {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    const ddl = readFileSync(join(process.cwd(), "scripts/sql/2026-11-30-prepaid-credits.sql"), "utf8");
    await db.execute(sql.raw(ddl));
    return db;
  }

  async function seedKey(db: Awaited<ReturnType<typeof setup>>) {
    const { sql } = await import("drizzle-orm");
    const userId = randomUUID();
    const apiKeyId = randomUUID();
    await db.execute(sql`
      INSERT INTO accounts (id, email, plan)
      VALUES (${userId}::uuid, ${`prepaid-${userId.slice(0, 8)}@example.com`}, 'free')
      ON CONFLICT DO NOTHING
    `);
    await db.execute(sql`
      INSERT INTO api_keys (id, user_id, key_hash, plan)
      VALUES (${apiKeyId}::uuid, ${userId}::uuid, ${`hash-${apiKeyId}`}, 'free')
    `);
    return { userId, apiKeyId };
  }

  test("monthly quota is spent before prepaid credits", async () => {
    const db = await setup();
    const { userId, apiKeyId } = await seedKey(db);
    const { recordPrepaidPurchase } = await import("@/lib/db/prepaid");
    const { consumeRateLimit, currentUsagePeriod } = await import("@/lib/api/rate-limit");
    const { sql } = await import("drizzle-orm");

    await recordPrepaidPurchase({
      userId,
      stripeSessionId: `cs_test_${randomUUID()}`,
      priceId: "price_pack5_test",
      credits: 50,
      amountUsdCents: 500,
      isOwnAccount: false,
      purchasedAt: new Date(),
    });

    const period = currentUsagePeriod();
    await db.execute(sql`
      INSERT INTO owner_usage (user_id, period, count)
      VALUES (${userId}::uuid, ${period}, ${FREE_LIMIT - 1})
      ON CONFLICT (user_id, period) DO UPDATE SET count = ${FREE_LIMIT - 1}
    `);

    const r = await consumeRateLimit(apiKeyId, "free", 1);
    assert.equal(r.allowed, true);
    assert.equal(r.source, "monthly");

    const prepaid = await db.execute(sql`
      SELECT remaining FROM prepaid_credits WHERE user_id = ${userId}::uuid
    `);
    const row = (((prepaid as { rows?: unknown[] }).rows ?? prepaid) as { remaining: number }[])[0];
    assert.equal(row.remaining, 50);
  });

  test("prepaid credits are used after monthly quota and stop at zero", async () => {
    const db = await setup();
    const { userId, apiKeyId } = await seedKey(db);
    const { recordPrepaidPurchase } = await import("@/lib/db/prepaid");
    const { consumeRateLimit, currentUsagePeriod } = await import("@/lib/api/rate-limit");
    const { sql } = await import("drizzle-orm");

    await recordPrepaidPurchase({
      userId,
      stripeSessionId: `cs_test_${randomUUID()}`,
      priceId: "price_pack5_test",
      credits: 3,
      amountUsdCents: 500,
      isOwnAccount: false,
      purchasedAt: new Date(),
    });

    const period = currentUsagePeriod();
    await db.execute(sql`
      INSERT INTO owner_usage (user_id, period, count)
      VALUES (${userId}::uuid, ${period}, ${FREE_LIMIT})
      ON CONFLICT (user_id, period) DO UPDATE SET count = ${FREE_LIMIT}
    `);

    for (let i = 0; i < 3; i++) {
      const r = await consumeRateLimit(apiKeyId, "free", 1);
      assert.equal(r.allowed, true, `prepaid ${i}`);
      assert.equal(r.source, "prepaid");
    }

    const blocked = await consumeRateLimit(apiKeyId, "free", 1);
    assert.equal(blocked.allowed, false);
  });

  test("a multi-unit call never spends a pack while monthly quota remains", async () => {
    const db = await setup();
    const { userId, apiKeyId } = await seedKey(db);
    const { recordPrepaidPurchase } = await import("@/lib/db/prepaid");
    const { consumeRateLimit, currentUsagePeriod } = await import("@/lib/api/rate-limit");
    const { sql } = await import("drizzle-orm");

    await recordPrepaidPurchase({
      userId,
      stripeSessionId: `cs_test_${randomUUID()}`,
      priceId: "price_pack5_test",
      credits: 2_500,
      amountUsdCents: 500,
      isOwnAccount: false,
      purchasedAt: new Date(),
    });
    const period = currentUsagePeriod();
    await db.execute(sql`
      INSERT INTO owner_usage (user_id, period, count)
      VALUES (${userId}::uuid, ${period}, ${FREE_LIMIT - 3})
      ON CONFLICT (user_id, period) DO UPDATE SET count = ${FREE_LIMIT - 3}
    `);

    // 3 monthly lookups left, a batch of 10 asks for more: refused, pack untouched.
    const straddle = await consumeRateLimit(apiKeyId, "free", 10);
    assert.equal(straddle.allowed, false);
    const left = await db.execute(sql`SELECT remaining FROM prepaid_credits WHERE user_id = ${userId}::uuid`);
    const remaining = (((left as { rows?: unknown[] }).rows ?? left) as { remaining: number }[])[0].remaining;
    assert.equal(remaining, 2_500);

    // The 3 monthly lookups go first, then the pack takes the batch.
    const monthly = await consumeRateLimit(apiKeyId, "free", 3);
    assert.equal(monthly.source, "monthly");
    const fromPack = await consumeRateLimit(apiKeyId, "free", 10);
    assert.equal(fromPack.allowed, true);
    assert.equal(fromPack.source, "prepaid");
    assert.equal(fromPack.prepaidRemaining, 2_490);
  });

  test("expired prepaid credits are not consumed", async () => {
    const db = await setup();
    const { userId, apiKeyId } = await seedKey(db);
    const { recordPrepaidPurchase } = await import("@/lib/db/prepaid");
    const { consumeRateLimit, currentUsagePeriod } = await import("@/lib/api/rate-limit");
    const { sql } = await import("drizzle-orm");

    const purchasedAt = new Date(Date.now() - 200 * 24 * 60 * 60 * 1000);
    await recordPrepaidPurchase({
      userId,
      stripeSessionId: `cs_test_${randomUUID()}`,
      priceId: "price_pack5_test",
      credits: 10,
      amountUsdCents: 500,
      isOwnAccount: false,
      purchasedAt,
    });

    const period = currentUsagePeriod();
    await db.execute(sql`
      INSERT INTO owner_usage (user_id, period, count)
      VALUES (${userId}::uuid, ${period}, ${FREE_LIMIT})
      ON CONFLICT (user_id, period) DO UPDATE SET count = ${FREE_LIMIT}
    `);

    const r = await consumeRateLimit(apiKeyId, "free", 1);
    assert.equal(r.allowed, false);
  });

  test("duplicate stripe session id only grants credits once", async () => {
    const db = await setup();
    const { userId } = await seedKey(db);
    const { recordPrepaidPurchase } = await import("@/lib/db/prepaid");
    const { sql } = await import("drizzle-orm");
    const sessionId = `cs_test_dup_${randomUUID()}`;

    const first = await recordPrepaidPurchase({
      userId,
      stripeSessionId: sessionId,
      priceId: "price_pack5_test",
      credits: 7,
      amountUsdCents: 500,
      isOwnAccount: false,
      purchasedAt: new Date(),
    });
    const second = await recordPrepaidPurchase({
      userId,
      stripeSessionId: sessionId,
      priceId: "price_pack5_test",
      credits: 7,
      amountUsdCents: 500,
      isOwnAccount: false,
      purchasedAt: new Date(),
    });

    assert.equal(first, true);
    assert.equal(second, false);

    const rows = await db.execute(sql`
      SELECT SUM(remaining)::int AS total FROM prepaid_credits WHERE user_id = ${userId}::uuid
    `);
    const total = (((rows as { rows?: unknown[] }).rows ?? rows) as { total: number }[])[0].total;
    assert.equal(total, 7);
  });

  test("concurrent consume cannot drive prepaid remaining below zero", async () => {
    const db = await setup();
    const { userId, apiKeyId } = await seedKey(db);
    const { recordPrepaidPurchase } = await import("@/lib/db/prepaid");
    const { consumeRateLimit, currentUsagePeriod } = await import("@/lib/api/rate-limit");
    const { sql } = await import("drizzle-orm");

    await recordPrepaidPurchase({
      userId,
      stripeSessionId: `cs_test_${randomUUID()}`,
      priceId: "price_pack5_test",
      credits: 10,
      amountUsdCents: 500,
      isOwnAccount: false,
      purchasedAt: new Date(),
    });

    const period = currentUsagePeriod();
    await db.execute(sql`
      INSERT INTO owner_usage (user_id, period, count)
      VALUES (${userId}::uuid, ${period}, ${FREE_LIMIT})
      ON CONFLICT (user_id, period) DO UPDATE SET count = ${FREE_LIMIT}
    `);

    const results = await Promise.all(Array.from({ length: 20 }, () => consumeRateLimit(apiKeyId, "free", 1)));
    const allowed = results.filter((r) => r.allowed);
    assert.equal(allowed.length, 10);

    const sum = await db.execute(sql`
      SELECT COALESCE(SUM(remaining), 0)::int AS total FROM prepaid_credits WHERE user_id = ${userId}::uuid
    `);
    const total = (((sum as { rows?: unknown[] }).rows ?? sum) as { total: number }[])[0].total;
    assert.equal(total, 0);
  });

  test("refund returns prepaid units when reservation came from a pack", async () => {
    const db = await setup();
    const { userId, apiKeyId } = await seedKey(db);
    const { recordPrepaidPurchase } = await import("@/lib/db/prepaid");
    const { consumeRateLimit, refundRateLimit, currentUsagePeriod } = await import("@/lib/api/rate-limit");
    const { sql } = await import("drizzle-orm");

    await recordPrepaidPurchase({
      userId,
      stripeSessionId: `cs_test_${randomUUID()}`,
      priceId: "price_pack5_test",
      credits: 5,
      amountUsdCents: 500,
      isOwnAccount: false,
      purchasedAt: new Date(),
    });

    const period = currentUsagePeriod();
    await db.execute(sql`
      INSERT INTO owner_usage (user_id, period, count)
      VALUES (${userId}::uuid, ${period}, ${FREE_LIMIT})
      ON CONFLICT (user_id, period) DO UPDATE SET count = ${FREE_LIMIT}
    `);

    const used = await consumeRateLimit(apiKeyId, "free", 1);
    assert.equal(used.source, "prepaid");
    await refundRateLimit(apiKeyId, "free", 1, used.source, used.prepaidCreditId);

    const sum = await db.execute(sql`
      SELECT COALESCE(SUM(remaining), 0)::int AS total FROM prepaid_credits WHERE user_id = ${userId}::uuid
    `);
    const total = (((sum as { rows?: unknown[] }).rows ?? sum) as { total: number }[])[0].total;
    assert.equal(total, 5);
  });

  test("is_own_account follows owner_relation self on api keys", async () => {
    const db = await setup();
    const { userId, apiKeyId } = await seedKey(db);
    const { accountIsOwnOperator, recordPrepaidPurchase } = await import("@/lib/db/prepaid");
    const { sql } = await import("drizzle-orm");

    assert.equal(await accountIsOwnOperator(userId), false);
    await db.execute(sql`UPDATE api_keys SET owner_relation = 'self' WHERE id = ${apiKeyId}::uuid`);
    assert.equal(await accountIsOwnOperator(userId), true);

    const sessionId = `cs_test_own_${randomUUID()}`;
    await recordPrepaidPurchase({
      userId,
      stripeSessionId: sessionId,
      priceId: "price_pack5_test",
      credits: 1,
      amountUsdCents: 500,
      isOwnAccount: true,
      purchasedAt: new Date(),
    });

    const rows = await db.execute(sql`
      SELECT is_own_account FROM prepaid_purchases WHERE stripe_session_id = ${sessionId}
    `);
    const isOwn = (((rows as { rows?: unknown[] }).rows ?? rows) as { is_own_account: boolean }[])[0]
      .is_own_account;
    assert.equal(isOwn, true);
  });
}