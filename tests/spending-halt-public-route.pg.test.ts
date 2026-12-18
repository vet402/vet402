// ============================================================
// GET /api/v1/spending-halt を実 Postgres で読む（2026-12-14）。
//   1. runtime_flags の停止の行が立っていれば true、下りていれば false、行が無ければ false
//   2. 表が読めなければ true（止めている側）
//   3. 何回呼んでも鍵なしの日の枠（keyless_daily_usage）の count が増えない
// TEST_DATABASE_URL が要る。npm run test:db。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("spending-halt public route pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("停止の行を毎回読み、鍵なしの日の枠に数えない", async () => {
    for (const file of ["2026-09-05-runtime-flags.sql", "2026-12-01-keyless-daily-usage.sql"]) {
      execFileSync("psql", [TEST_DB, "-q", "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql", file)], {
        stdio: "pipe",
      });
    }
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { setSpendingHalt, SPENDING_HALT_FLAG } = await import("@/lib/observatory/kill-switch");
    const { rowsOf } = await import("@/lib/settlements/upsert");
    const { GET } = await import("@/app/api/v1/spending-halt/route");

    const db = getDb();
    assert.ok(db);
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS ip_rate_limits (bucket_key text PRIMARY KEY, count bigint NOT NULL DEFAULT 0, reset_at timestamptz NOT NULL)
    `);
    await db.execute(sql`TRUNCATE ip_rate_limits`);
    await db.execute(sql`DELETE FROM runtime_flags WHERE name = ${SPENDING_HALT_FLAG}`);
    // 前の行が残っていても、増えないことを差で確かめる。
    await db.execute(sql`INSERT INTO keyless_daily_usage (ip_hash, day, count) VALUES ('probe-baseline', CURRENT_DATE, 1) ON CONFLICT DO NOTHING`);
    const usageTotal = async () =>
      Number(rowsOf<{ total: string | number }>(await db.execute(sql`SELECT coalesce(sum(count), 0) AS total FROM keyless_daily_usage`))[0]?.total ?? 0);
    const usageBefore = await usageTotal();

    const read = async () => {
      const res = await GET(new NextRequest("http://localhost/api/v1/spending-halt"));
      assert.equal(res.status, 200);
      assert.match(res.headers.get("Cache-Control") ?? "", /no-store/);
      const body = (await res.json()) as Record<string, unknown>;
      assert.deepEqual(Object.keys(body).sort(), ["as_of", "spending_halted"]);
      return body.spending_halted;
    };

    assert.equal(await read(), false, "行が無い＝止めていない");

    await setSpendingHalt({ enabled: true, reason: "pg test: stop", updatedBy: "test" });
    assert.equal(await read(), true, "停止の行が立てば、次の読みから true（キャッシュしない）");

    await setSpendingHalt({ enabled: false, reason: "pg test: resume", updatedBy: "test" });
    assert.equal(await read(), false, "下ろせば、次の読みから false");

    // 表が読めない（落ちた・別の DB を指している）→ 止めている側。
    await db.execute(sql`ALTER TABLE runtime_flags RENAME TO runtime_flags_hidden`);
    try {
      assert.equal(await read(), true, "停止の表を読めないなら true");
    } finally {
      await db.execute(sql`ALTER TABLE runtime_flags_hidden RENAME TO runtime_flags`);
    }

    assert.equal(await usageTotal(), usageBefore, "鍵なしの日の枠の count は増えない");
    await db.execute(sql`DELETE FROM keyless_daily_usage WHERE ip_hash = 'probe-baseline'`);
    await db.execute(sql`DELETE FROM runtime_flags WHERE name = ${SPENDING_HALT_FLAG}`);
  });
}
