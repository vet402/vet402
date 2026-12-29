// 2026-12-14: 週の口（GET /api/v1/usage/weekly）の keyless_daily_limit の口ごとの欄と、食い違いの欄を本物の DB で確かめる。
// Run: TEST_DATABASE_URL=postgresql://localhost/<使い捨て> npx tsx --test --test-force-exit --test-concurrency=1 tests/keyless-daily-weekly-1214.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("keyless daily weekly split (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.PROXY_HEADER_SOURCE = "generic";

  test("週の口: 口ごとの keyless_daily_limit、HTTP の合計、MCP の合計、分布と使い切りの食い違い", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { GET: weeklyGET } = await import("@/app/api/v1/usage/weekly/route");
    const { utcWeekStart, utcDay } = await import("@/lib/api/keyless-week");
    const { NextRequest } = await import("next/server");
    const db = getDb()!;
    const week = utcWeekStart(new Date());
    const today = utcDay(new Date());
    await db.execute(sql`TRUNCATE client_usage_daily, keyless_decision_caller_days, ip_rate_limits`);
    const prevDaily = process.env.KEYLESS_DAILY_X402;
    process.env.KEYLESS_DAILY_X402 = "1";
    try {
      const read = async () => {
        const res = await weeklyGET(
          new NextRequest(`https://vet402.com/api/v1/usage/weekly?week=${week}`, { headers: { "x-real-ip": "203.0.113.90" } }),
        );
        assert.equal(res.status, 200);
        return (await res.json()) as Record<string, unknown> & {
          keyless_daily_limit_calls: number;
          keyless_daily_limit_by_route: Record<string, number>;
          keyless_daily_limit_mcp_calls: number;
          keyless_daily_limit_check: Record<string, unknown>;
        };
      };

      // 何も無い週: 使い切りの記録が始まっていないので null（0 ではない）。分布も集め始めていないので null。
      const empty = await read();
      assert.equal(empty.keyless_daily_limit_calls, 0);
      assert.deepEqual(empty.keyless_daily_limit_by_route, {});
      assert.equal(empty.keyless_daily_limit_check.caller_days_used_up, null);
      assert.equal(empty.keyless_daily_limit_check.caller_days_over_limit_incl_uncapped, null);
      assert.equal(empty.keyless_daily_limit_check.possible_gap, null);
      assert.equal(empty.keyless_daily_limit_check.caller_max_by_day, null);
      assert.equal(empty.keyless_daily_limit_check.days_with_caller_over_limit_incl_uncapped, null);

      for (const [route, n] of [
        ["rest:check", 5],
        ["rest:decision", 2],
        ["decision", 1],
        ["mcp:check_x402_seller", 4],
      ] as const) {
        await db.execute(sql`INSERT INTO client_usage_daily (day, client, route, count) VALUES (${today}::date, 'keyless_daily_limit', ${route}, ${n})`);
      }
      await db.execute(sql`INSERT INTO client_usage_daily (day, client, route, count) VALUES (${today}::date, 'keyless_daily_limit_reached', 'rest:check', 1)`);
      // 分布: 1 日 1,150 回の 200 を受けた呼び手が 2 人（上限が効いていれば起きない）、50 回が 1 人。
      await db.execute(sql`INSERT INTO keyless_decision_caller_days (day, caller_hash, calls) VALUES
        (${today}::date, 'h1', 1150), (${today}::date, 'h2', 1150), (${today}::date, 'h3', 50)`);

      const filled = await read();
      assert.equal(filled.keyless_daily_limit_calls, 8, "the existing total stays HTTP answers (5 + 2 + 1)");
      assert.deepEqual(filled.keyless_daily_limit_by_route, {
        "rest:check": 5,
        "rest:decision": 2,
        decision: 1,
        "mcp:check_x402_seller": 4,
      });
      assert.equal(filled.keyless_daily_limit_mcp_calls, 4);
      const check = filled.keyless_daily_limit_check;
      assert.equal(check.status, "ok");
      assert.equal(check.caller_days_over_limit_incl_uncapped, 2);
      assert.equal(check.caller_days_used_up, 1);
      assert.equal(check.used_up_observed_from, today);
      assert.equal(check.possible_gap, true, "2 caller-days over the limit but 1 used up: possible_gap shows");
      // 日ごとの最多だけ（ハッシュも IP も出さない）と、2 つの枠の合計 1,100 を超えた日の数。
      assert.deepEqual(check.caller_max_by_day, [{ day: today, max_calls: 1150 }]);
      assert.equal(check.days_with_caller_over_limit_incl_uncapped, 1);
      assert.ok(!JSON.stringify(filled).includes("h1"), "no caller hash in the answer");
      console.log(`#13 weekly: mcp_calls=${filled.keyless_daily_limit_mcp_calls} caller_max_by_day=${JSON.stringify(check.caller_max_by_day)} days_over=${check.days_with_caller_over_limit_incl_uncapped}`);

      await db.execute(sql`DELETE FROM keyless_decision_caller_days WHERE calls > 1100`);
      const fine = await read();
      assert.equal(fine.keyless_daily_limit_check.caller_days_over_limit_incl_uncapped, 0, "0 is a read 0, not null");
      assert.equal(fine.keyless_daily_limit_check.possible_gap, false);
      assert.deepEqual(fine.keyless_daily_limit_check.caller_max_by_day, [{ day: today, max_calls: 50 }]);
      assert.equal(fine.keyless_daily_limit_check.days_with_caller_over_limit_incl_uncapped, 0, "0 is a read 0, not null");

      process.env.KEYLESS_DAILY_X402 = "0";
      const off = await read();
      assert.equal(off.keyless_daily_limit_check.status, "cap_off");
      assert.equal(off.keyless_daily_limit_check.caller_days_used_up, null);
    } finally {
      if (prevDaily === undefined) delete process.env.KEYLESS_DAILY_X402;
      else process.env.KEYLESS_DAILY_X402 = prevDaily;
    }
  });

  test("無料の最後の 1 回（枠ごと。ここは mcp の 100 回目）だけ keyless_daily_limit_reached を 1 足す（同じ日の 2 回目は足さない）", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { setAfterResponseSchedulerForTest } = await import("@/lib/util/after-response");
    const { tryConsumeKeylessDailyFreeSlot } = await import("@/lib/keyless-daily/usage");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE client_usage_daily, keyless_daily_usage`);
    const pending: Array<() => Promise<void>> = [];
    setAfterResponseSchedulerForTest((task) => pending.push(task));
    try {
      const day = "2026-12-14";
      const results: string[] = [];
      for (let i = 0; i < 102; i++) results.push(await tryConsumeKeylessDailyFreeSlot("hash-reached", "mcp", day, "rest:check"));
      assert.equal(results.filter((r) => r === "allowed").length, 100);
      assert.equal(results[100], "exceeded");
      for (const task of pending.splice(0)) await task();
      const rows = (await db.execute(
        sql`SELECT route, count FROM client_usage_daily WHERE client = 'keyless_daily_limit_reached'`,
      )) as unknown as { rows?: { route: string; count: number }[] } | { route: string; count: number }[];
      const list = Array.isArray(rows) ? rows : (rows.rows ?? []);
      assert.deepEqual(list.map((r) => [r.route, Number(r.count)]), [["rest:check", 1]]);
    } finally {
      setAfterResponseSchedulerForTest(null);
    }
  });
}
