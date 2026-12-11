// 期限の読みが auth と同じか。列が無い DB でも getAccountById は落ちない。
// ログ削除は期限切れ USDC を free の 90 日にする。
// Run: TEST_DATABASE_URL=postgresql://takeshi@localhost:5432/<local> npx tsx --test tests/pro-plan-readers.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("pro plan readers pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const DAY = 24 * 60 * 60 * 1000;

  test("expired USDC is free for keys and log retention; a missing pro_until column does not throw", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { getAccountById } = await import("@/lib/db/accounts");
    const { plansEnforcedForKeys } = await import("@/lib/billing/enforced-plan");
    const { purgeExpiredLogs } = await import("@/lib/cron/log-retention");
    const db = getDb()!;
    const rows = (raw: unknown) =>
      (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
    const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
    const id = () => randomUUID();

    await db.execute(sql`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS pro_until timestamptz`);

    const expiredId = id();
    const liveId = id();
    const stripeId = id();
    const compedId = id();
    const expiredKey = id();
    const liveKey = id();
    const stripeKey = id();
    const compedKey = id();
    const stamp = Date.now().toString(36);

    try {
      await db.execute(sql`
        INSERT INTO accounts (id, email, plan, stripe_subscription_id, pro_until) VALUES
          (${expiredId}::uuid, ${"expired-" + stamp + "@example.com"}, 'pro', NULL, ${ago(1)}::timestamptz),
          (${liveId}::uuid, ${"live-" + stamp + "@example.com"}, 'pro', NULL, ${new Date(Date.now() + 10 * DAY).toISOString()}::timestamptz),
          (${stripeId}::uuid, ${"stripe-" + stamp + "@example.com"}, 'pro', 'sub_live', ${ago(1)}::timestamptz),
          (${compedId}::uuid, ${"comped-" + stamp + "@example.com"}, 'pro', NULL, NULL)
      `);
      await db.execute(sql`
        INSERT INTO api_keys (id, user_id, name, key_hash, plan) VALUES
          (${expiredKey}::uuid, ${expiredId}::uuid, 'expired', ${"h-exp-" + stamp}, 'pro'),
          (${liveKey}::uuid, ${liveId}::uuid, 'live', ${"h-live-" + stamp}, 'pro'),
          (${stripeKey}::uuid, ${stripeId}::uuid, 'stripe', ${"h-stripe-" + stamp}, 'pro'),
          (${compedKey}::uuid, ${compedId}::uuid, 'comped', ${"h-comped-" + stamp}, 'pro')
      `);
      await db.execute(sql`
        INSERT INTO trust_events (api_key_id, wallet, signals, created_at) VALUES
          (${expiredKey}::uuid, ${"exp-old-" + stamp}, '{}'::jsonb, ${ago(100)}::timestamptz),
          (${expiredKey}::uuid, ${"exp-new-" + stamp}, '{}'::jsonb, ${ago(10)}::timestamptz),
          (${liveKey}::uuid, ${"live-old-" + stamp}, '{}'::jsonb, ${ago(100)}::timestamptz),
          (${stripeKey}::uuid, ${"stripe-old-" + stamp}, '{}'::jsonb, ${ago(100)}::timestamptz),
          (${stripeKey}::uuid, ${"stripe-ancient-" + stamp}, '{}'::jsonb, ${ago(400)}::timestamptz),
          (${compedKey}::uuid, ${"comped-old-" + stamp}, '{}'::jsonb, ${ago(100)}::timestamptz)
      `);

      const expired = await getAccountById(expiredId);
      assert.equal(expired?.plan, "pro");
      assert.ok(expired?.proUntil instanceof Date);
      assert.ok(expired!.proUntil!.getTime() < Date.now());
      assert.deepEqual(await plansEnforcedForKeys(expiredId, ["pro", "scale"]), ["free", "scale"]);

      const stripe = await plansEnforcedForKeys(stripeId, ["pro"]);
      assert.deepEqual(stripe, ["pro"]);
      assert.deepEqual(await plansEnforcedForKeys(compedId, ["pro"]), ["pro"]);
      assert.deepEqual(await plansEnforcedForKeys(liveId, ["pro"]), ["pro"]);

      await purgeExpiredLogs();
      const left = rows(
        await db.execute(sql`SELECT wallet FROM trust_events WHERE wallet LIKE ${"%-" + stamp} ORDER BY wallet`),
      ).map((row) => String(row.wallet));
      assert.deepEqual(left, [
        `comped-old-${stamp}`,
        `exp-new-${stamp}`,
        `live-old-${stamp}`,
        `stripe-old-${stamp}`,
      ]);
    } finally {
      await db.execute(sql`DELETE FROM trust_events WHERE wallet LIKE ${"%-" + stamp}`);
      await db.execute(sql`DELETE FROM api_keys WHERE key_hash LIKE ${"h-%-" + stamp}`);
      await db.execute(sql`
        DELETE FROM accounts WHERE id IN (
          ${expiredId}::uuid, ${liveId}::uuid, ${stripeId}::uuid, ${compedId}::uuid
        )
      `);
    }

    const bareId = id();
    await db.execute(sql`
      INSERT INTO accounts (id, email, plan) VALUES (${bareId}::uuid, ${"bare-" + stamp + "@example.com"}, 'pro')
    `);
    await db.execute(sql`ALTER TABLE accounts DROP COLUMN pro_until`);
    try {
      const bare = await getAccountById(bareId);
      assert.equal(bare?.plan, "pro");
      assert.equal(bare?.proUntil, null);
      assert.equal(bare?.email, `bare-${stamp}@example.com`);
      assert.deepEqual(await plansEnforcedForKeys(bareId, ["pro"]), ["pro"]);
    } finally {
      await db.execute(sql`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS pro_until timestamptz`);
      await db.execute(sql`DELETE FROM accounts WHERE id = ${bareId}::uuid`);
    }
  });
}
