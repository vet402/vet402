// 鍵つき presign の hook_usage_daily。decision_usage_daily と api_usage は触らない。
// Run: TEST_DATABASE_URL=postgresql://localhost/hook_usage_t1 npx tsx --test --test-force-exit --test-concurrency=1 tests/hook-usage.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("hook usage (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.PROXY_HEADER_SOURCE = "generic";

  const presignBody = (recommendation: string | null = "ALLOW") =>
    JSON.stringify({ recommendation, not_in_catalog: false, reason_codes: recommendation ? ["l0_pass"] : [] });

  let ipSeq = 0;
  async function presignViaRoute(auth?: string, recommendation: string | null = "ALLOW", network = "eip155:42220") {
    const { setAfterResponseSchedulerForTest } = await import("@/lib/util/after-response");
    const { handleKeylessCheckRoute } = await import("@/lib/api/keyless-check-route");
    const pending: Array<() => Promise<void>> = [];
    setAfterResponseSchedulerForTest((task) => pending.push(task));
    const req = new NextRequest(
      `https://vet402.com/api/v1/check/presign?network=${encodeURIComponent(network)}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": `198.51.100.${++ipSeq}`,
          ...(auth ? { authorization: `Bearer ${auth}` } : {}),
        },
        body: "{}",
      },
    );
    const res = await handleKeylessCheckRoute(req, "rest:presign", async () =>
      new Response(presignBody(recommendation), { status: 200, headers: { "content-type": "application/json" } }),
    );
    const text = await res.text();
    while (pending.length) await pending.shift()!();
    setAfterResponseSchedulerForTest(null);
    return { status: res.status, body: JSON.parse(text) as Record<string, unknown> };
  }

  const rowsOf = <T,>(raw: unknown): T[] => {
    if (Array.isArray(raw)) return raw as T[];
    const rows = (raw as { rows?: unknown[] })?.rows;
    return Array.isArray(rows) ? (rows as T[]) : [];
  };

  test("valid key and Celo network increments hook_usage_daily only", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { createApiKey } = await import("@/lib/db/api-keys");
    const db = getDb()!;
    execFileSync("psql", [TEST_DB, "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql/2026-12-24-hook-usage-daily.sql")], {
      stdio: "pipe",
    });
    await db.execute(
      sql`TRUNCATE hook_usage_daily, decision_usage_daily, api_usage, client_usage_daily, ip_rate_limits`,
    );
    const { key } = await createApiKey({ plan: "free", name: "hook-usage" });
    const res = await presignViaRoute(key);
    assert.equal(res.status, 200);
    const hookRows = rowsOf<{ count: number }>(
      await db.execute(sql`SELECT count::int AS count FROM hook_usage_daily WHERE chain = 'eip155:42220'`),
    );
    const decision = rowsOf<{ n: number }>(
      await db.execute(sql`SELECT COALESCE(sum(count), 0)::int AS n FROM decision_usage_daily`),
    );
    const usage = rowsOf<{ n: number }>(await db.execute(sql`SELECT COALESCE(sum(count), 0)::int AS n FROM api_usage`));
    assert.equal(hookRows[0]?.count, 1);
    assert.equal(decision[0]?.n, 0);
    assert.equal(usage[0]?.n, 0);
    console.log(`#1 hook=${hookRows[0]?.count} decision=0 api_usage=0`);
  });

  test("missing, bogus, revoked keys and null recommendation do not increment", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { createApiKey, revokeApiKey } = await import("@/lib/db/api-keys");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE hook_usage_daily, ip_rate_limits`);
    const { key, id } = await createApiKey({ plan: "free" });
    const baseline = await presignViaRoute();
    const bogus = await presignViaRoute("vouch_live_deadbeef");
    assert.equal(JSON.stringify(bogus.body), JSON.stringify(baseline.body));
    const nullRec = await presignViaRoute(key, null);
    assert.equal(nullRec.body.recommendation, null);
    await revokeApiKey(id);
    const revoked = await presignViaRoute(key);
    assert.equal(JSON.stringify(revoked.body), JSON.stringify(baseline.body));
    const n = rowsOf<{ n: number }>(
      await db.execute(sql`SELECT COALESCE(sum(count), 0)::int AS n FROM hook_usage_daily`),
    )[0]?.n;
    assert.equal(n, 0);
    console.log(`#2 hook sum=${n}`);
  });

  test("without hook_usage_daily table presign still answers 200", async () => {
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const db = getDb()!;
    await db.execute(sql`DROP TABLE IF EXISTS hook_usage_daily`);
    try {
      const res = await presignViaRoute();
      assert.equal(res.status, 200);
      console.log("#3 dropped table status=200");
    } finally {
      execFileSync(
        "psql",
        [TEST_DB, "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql/2026-12-24-hook-usage-daily.sql")],
        { stdio: "pipe" },
      );
    }
  });

  test("account deletion rekeys hook_usage and monthly freeze splits decision and hook calls", async () => {
    execFileSync(
      "psql",
      [TEST_DB, "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql/2026-12-24-hook-usage-daily.sql")],
      { stdio: "pipe" },
    );
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { deleteAccountForOwner } = await import("@/lib/db/account-deletion");
    const { loadMonthlyDecisionUsage, parseMonthlyUsageQuery } = await import("@/lib/api/decision-usage");
    const { accounts, apiKeys } = await import("@/lib/db/schema");
    const db = getDb()!;
    const owner = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const keyId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    await db.execute(sql`TRUNCATE hook_usage_daily, decision_usage_daily, decision_usage_monthly_published`);
    await db.execute(sql`DELETE FROM api_keys WHERE id = ${keyId}::uuid OR user_id = ${owner}::uuid`);
    await db.execute(sql`DELETE FROM accounts WHERE id = ${owner}::uuid`);
    await db.insert(accounts).values({ id: owner, email: "hook-owner@example.com", plan: "free" });
    await db.insert(apiKeys).values({
      id: keyId,
      userId: owner,
      keyHash: "hook-test-hash",
      plan: "free",
      ownerRelation: "external",
    });
    await db.execute(
      sql`INSERT INTO decision_usage_daily (day, api_key_id, chain, count) VALUES ('2026-10-05'::date, ${keyId}::uuid, 'eip155:42220', 2)`,
    );
    await db.execute(
      sql`INSERT INTO hook_usage_daily (day, api_key_id, chain, count) VALUES ('2026-10-05'::date, ${keyId}::uuid, 'eip155:42220', 3)`,
    );
    const del = await deleteAccountForOwner(owner);
    assert.equal(del.status, "deleted", JSON.stringify(del));
    assert.equal(
      rowsOf<{ n: number }>(
        await db.execute(sql`SELECT count(*)::int AS n FROM hook_usage_daily WHERE api_key_id = ${keyId}::uuid`),
      )[0]?.n,
      0,
    );
    const hookDetached = rowsOf<{ count: number; relation_snapshot: string }>(
      await db.execute(
        sql`SELECT count::int AS count, relation_snapshot FROM hook_usage_daily WHERE chain = 'eip155:42220'`,
      ),
    );
    assert.equal(hookDetached.length, 1);
    assert.equal(hookDetached[0]?.count, 3);
    assert.equal(hookDetached[0]?.relation_snapshot, "external");
    const parsed = parseMonthlyUsageQuery("eip155:42220", "2026-10");
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    await loadMonthlyDecisionUsage(parsed, new Date("2026-11-04T00:00:00.000Z"));
    const published = rowsOf<{ calls: number; hook_calls: number }>(
      await db.execute(
        sql`SELECT calls::int AS calls, hook_calls::int AS hook_calls
            FROM decision_usage_monthly_published
            WHERE month = '2026-10-01'::date AND chain = 'eip155:42220' AND relation = 'external'`,
      ),
    );
    assert.equal(published[0]?.calls, 2);
    assert.equal(published[0]?.hook_calls, 3);
    console.log(`#5 monthly external decision=${published[0]?.calls} hook=${published[0]?.hook_calls}`);
  });
}