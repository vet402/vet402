// ============================================================
// purge-logs のプライバシーの穴（2026-12-08 privacy D1・D3）を本物の Postgres で。
//
// 固定すること:
//   D1 退会したアカウントの問い合わせの記録（trust_events）は、鍵との結び付きを外した後も free の 90 日で消える。
//      手で消した鍵（api_keys に無い id）の行も同じ。自社の測定（signals.kind = 'benchmark_seed'・鍵なし）は
//      何日経っても消さない。90 日より新しい行と、生きている鍵の行の扱いは従来どおり。
//   D3 keyless_daily_usage は UTC の前日より古い行を消し、当日と前日は残す。
//
// Run: TEST_DATABASE_URL=postgresql://takeshi@localhost:5432/<local db> \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/log-retention-privacy-1208.pg.test.ts
// 表は drizzle-kit push（--url）で作った手元の試験用 DB を前提にする。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("log retention privacy 1208 (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const OWNER = "11111111-1111-4111-8111-111111111111";
  const KEY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const LIVE_KEY = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const GONE_KEY = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"; // 手で消した鍵（api_keys に行が無い）
  const DAY = 24 * 60 * 60 * 1000;

  test("purge-logs: 退会者の問い合わせの記録・鍵なしの日ごとの枠", async (t) => {
    const { purgeExpiredLogs } = await import("@/lib/cron/log-retention");
    const { deleteAccountForOwner } = await import("@/lib/db/account-deletion");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    const rows = (raw: unknown) =>
      (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
    const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

    await t.test("D1: 退会者の行と消えた鍵の行は 90 日で消え、benchmark_seed は残る", async () => {
      await db.execute(sql`TRUNCATE trust_events, api_keys, accounts, decision_usage_daily, prepaid_purchases CASCADE`);
      await db.execute(sql`INSERT INTO accounts (id, email, plan) VALUES (${OWNER}::uuid, 'leaver@example.com', 'free')`);
      await db.execute(sql`INSERT INTO api_keys (id, user_id, name, key_hash, plan) VALUES
        (${KEY}::uuid, ${OWNER}::uuid, 'k', 'hash-a', 'free'),
        (${LIVE_KEY}::uuid, NULL, 'live', 'hash-c', 'free')`);
      await db.execute(sql`INSERT INTO trust_events (api_key_id, wallet, signals, created_at) VALUES
        (${KEY}::uuid, 'leaver-old', '{"kind":"payee_score"}'::jsonb, ${ago(120)}::timestamptz),
        (${KEY}::uuid, 'leaver-new', '{"kind":"payee_score"}'::jsonb, ${ago(10)}::timestamptz),
        (${GONE_KEY}::uuid, 'gone-key-old', '{"kind":"seller_score"}'::jsonb, ${ago(120)}::timestamptz),
        (NULL, 'unnamed-keyless-old', NULL, ${ago(120)}::timestamptz),
        (NULL, 'bench-old', '{"kind":"benchmark_seed"}'::jsonb, ${ago(400)}::timestamptz),
        (NULL, 'bench-new', '{"kind":"benchmark_seed"}'::jsonb, ${ago(1)}::timestamptz),
        (${LIVE_KEY}::uuid, 'live-old', '{"kind":"seller_score"}'::jsonb, ${ago(120)}::timestamptz),
        (${LIVE_KEY}::uuid, 'live-new', '{"kind":"seller_score"}'::jsonb, ${ago(10)}::timestamptz)`);

      const deleted = await deleteAccountForOwner(OWNER);
      assert.equal(deleted.status, "deleted");
      if (deleted.status === "deleted") assert.equal(deleted.queryLogsUnlinked, 2);

      const r = await purgeExpiredLogs();
      // 鍵なし・消えた鍵の 3 行（leaver-old・gone-key-old・unnamed-keyless-old）と、生きた鍵の 90 日超 1 行
      assert.equal(r.unlinkedTrustEventsDeleted, 3, JSON.stringify(r));
      assert.equal(r.trustEventsDeleted, 1, JSON.stringify(r));

      const left = rows(await db.execute(sql`SELECT wallet FROM trust_events ORDER BY wallet`)).map((x) => x.wallet);
      assert.deepEqual(left, ["bench-new", "bench-old", "leaver-new", "live-new"]);

      // 2 回目は何も消さない（毎日の cron で同じ行を数え直さない）
      const again = await purgeExpiredLogs();
      assert.equal(again.unlinkedTrustEventsDeleted, 0);
      assert.equal(again.trustEventsDeleted, 0);
    });

    await t.test("D3: keyless_daily_usage は前日より古い行を消し、当日と前日は残す", async () => {
      await db.execute(sql`TRUNCATE keyless_daily_usage`);
      const day = (offset: number) => new Date(Date.now() - offset * DAY).toISOString().slice(0, 10);
      await db.execute(sql`INSERT INTO keyless_daily_usage (ip_hash, day, count) VALUES
        ('h-today', ${day(0)}::date, 5),
        ('h-yesterday', ${day(1)}::date, 7),
        ('h-2days', ${day(2)}::date, 9),
        ('h-old', ${day(30)}::date, 1)`);
      const r = await purgeExpiredLogs();
      assert.equal(r.keylessDailyUsageDeleted, 2, JSON.stringify(r));
      const left = rows(await db.execute(sql`SELECT ip_hash FROM keyless_daily_usage ORDER BY ip_hash`)).map((x) => x.ip_hash);
      assert.deepEqual(left, ["h-today", "h-yesterday"]);
    });

    await t.test("D3: 表がまだ無い環境では null を返し、他の掃除は落とさない", async () => {
      await db.execute(sql`ALTER TABLE keyless_daily_usage RENAME TO keyless_daily_usage_hidden`);
      try {
        const r = await purgeExpiredLogs();
        assert.equal(r.keylessDailyUsageDeleted, null);
        assert.equal(typeof r.trustEventsDeleted, "number");
      } finally {
        await db.execute(sql`ALTER TABLE keyless_daily_usage_hidden RENAME TO keyless_daily_usage`);
      }
    });
  });
}
