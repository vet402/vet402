// ============================================================
// /api/v1/stats/public の SQL を実 DB で固定する（2026-11-30 A-L6）。
// 自社の鍵・自社の持ち主の契約・窓の外の行を数えないこと、と表ごとの数え方。
//
// Run: TEST_DATABASE_URL=postgres://takeshi@localhost:5432/<test db> \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/public-stats.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("public stats (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("stats: the SQL leaves out vet402's own keys and accounts and counts each table", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { readStatsInputsFromDb, buildPublicStats } = await import("@/lib/stats/public-stats");
    const db = getDb()!;
    const now = new Date("2026-11-30T09:00:00Z");

    await db.execute(
      sql`TRUNCATE client_usage_daily, site_events_daily, decision_usage_daily, prepaid_purchases, api_keys, accounts CASCADE`,
    );

    const id = async (q: ReturnType<typeof sql>) => ((await db.execute(q)) as unknown as { id: string }[])[0].id;
    const own = await id(sql`INSERT INTO accounts (email, plan, stripe_subscription_id) VALUES ('ops@own.example', 'pro', 'sub_own') RETURNING id::text AS id`);
    const paid = await id(sql`INSERT INTO accounts (email, plan, stripe_subscription_id) VALUES ('a@paid.example', 'scale', 'sub_paid') RETURNING id::text AS id`);
    await db.execute(sql`INSERT INTO accounts (email, plan) VALUES ('b@free.example', 'free')`);
    const ownKey = await id(sql`INSERT INTO api_keys (user_id, key_hash, owner_relation) VALUES (${own}::uuid, 'h-own', 'self') RETURNING id::text AS id`);
    const k1 = await id(sql`INSERT INTO api_keys (user_id, key_hash, owner_relation) VALUES (${paid}::uuid, 'h-1', 'external') RETURNING id::text AS id`);
    await db.execute(sql`INSERT INTO api_keys (key_hash, revoked_at) VALUES ('h-2', now())`);

    await db.execute(sql`INSERT INTO decision_usage_daily (day, api_key_id, chain, count) VALUES
      ('2026-11-29', ${ownKey}::uuid, 'eip155:8453', 50),
      ('2026-11-28', ${k1}::uuid, 'eip155:8453', 2),
      ('2026-11-29', ${k1}::uuid, 'eip155:8453', 3),
      ('2026-10-01', ${k1}::uuid, 'eip155:8453', 99)`);
    await db.execute(sql`INSERT INTO client_usage_daily (day, client, route, count) VALUES
      ('2026-11-29', 'other', 'rest:check', 4),
      ('2026-11-29', 'self-monitor', 'rest:check', 40),
      ('2026-11-20', 'cursor', 'mcp:initialize', 3),
      ('2026-11-20', 'claude', 'mcp:check_x402_seller', 1),
      ('2026-11-29', 'crawler', 'mcp:initialize', 9)`);
    await db.execute(sql`INSERT INTO site_events_daily (day, event, path, source, count) VALUES
      ('2026-11-29', 'page_view', '/', 'direct', 6),
      ('2026-11-10', 'page_view', '/docs/api', 'google', 2),
      ('2026-11-29', 'docs_click', '/', 'direct', 100)`);
    await db.execute(sql`INSERT INTO prepaid_purchases (user_id, stripe_session_id, price_id, credits, amount_usd_cents, is_own_account, created_at) VALUES
      (${paid}::uuid, 'cs_1', 'price_x', 100, 500, false, '2026-11-25T00:00:00Z'),
      (${own}::uuid, 'cs_2', 'price_x', 100, 500, true, '2026-11-25T00:00:00Z')`);

    const inputs = await readStatsInputsFromDb(db, now);
    const body = buildPublicStats({ ...inputs, npm: { readAt: null, packages: [] } }, now);
    const [w7, w30] = body.windows;

    assert.deepEqual(body.keys, { issued: 2, active: 1 });
    assert.deepEqual(body.paid, { subscriptions: 1, prepaid_purchases_30d: 1 });
    assert.equal(w7.page_views, 6);
    assert.equal(w30.page_views, 8);
    assert.equal(w7.keyless_calls?.check_calls, 4);
    assert.equal(w7.mcp?.connections, 0);
    assert.equal(w30.mcp?.connections, 3);
    assert.equal(w30.mcp?.tool_calls, 1);
    assert.equal(w7.bots?.mcp_connections, 9);
    assert.deepEqual(w7.keyed, { calls: null, calls_withheld: true, keys_used: 1, keys_used_on_2_or_more_days: 1 });
    assert.deepEqual(body.counting_since, { client_usage: "2026-11-20", page_views: "2026-11-10", keyed_usage: "2026-10-01" });
  });
}
