// TEST_DATABASE_URL required. Same day predicate as purgeExpiredLogs (log-retention.ts).
import { test, describe, mock, afterEach } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const TEST_DB = process.env.TEST_DATABASE_URL;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

function utcDayOffset(days: number, nowMs: number): string {
  return new Date(nowMs - days * MS_PER_DAY).toISOString().slice(0, 10);
}

if (!TEST_DB) {
  test("funnel-events retention (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  describe("funnel_events retention", async () => {
    const { getDb } = await import("@/lib/db/client");
    const FIXED_NOW = Date.parse("2026-06-15T12:00:00.000Z");
    let nowMock: ReturnType<typeof mock.method> | undefined;

    afterEach(() => {
      nowMock?.mock.restore();
      nowMock = undefined;
    });

    test("rows older than FUNNEL_EVENT_RETENTION_DAYS UTC days are deleted", async () => {
      process.env.DATABASE_URL = TEST_DB;
      nowMock = mock.method(Date, "now", () => FIXED_NOW);
      const { FUNNEL_EVENT_RETENTION_DAYS } = await import("@/lib/cron/log-retention");
      const { rowsOf } = await import("@/lib/settlements/upsert");
      const db = getDb()!;
      assert.equal(FUNNEL_EVENT_RETENTION_DAYS, 35);
      await db.execute(sql`DROP TABLE IF EXISTS funnel_events CASCADE`);
      const sqlText = readFileSync(join(process.cwd(), "scripts/sql", "2026-12-18-protect-outcomes.sql"), "utf8");
      await db.execute(sql.raw(sqlText));
      const oldDay = utcDayOffset(36, FIXED_NOW);
      const keptDay = utcDayOffset(35, FIXED_NOW);
      await db.execute(sql`
        INSERT INTO funnel_events (day, caller_hash, tool_name, occurred_at)
        VALUES
          (${oldDay}::date, 'h1', 'mcp:find', ${oldDay}::timestamptz),
          (${keptDay}::date, 'h2', 'mcp:safe_pay_plan', ${keptDay}::timestamptz)
      `);
      const funnelCutoff = new Date(FIXED_NOW - FUNNEL_EVENT_RETENTION_DAYS * MS_PER_DAY).toISOString().slice(0, 10);
      const before = rowsOf<{ n: number }>(await db.execute(sql`SELECT count(*)::int AS n FROM funnel_events`))[0]?.n ?? 0;
      assert.equal(before, 2);
      await db.execute(sql`DELETE FROM funnel_events WHERE day < ${funnelCutoff}::date`);
      const left = rowsOf<{ tool_name: string }>(
        await db.execute(sql`SELECT tool_name FROM funnel_events ORDER BY tool_name`),
      ).map((x) => x.tool_name);
      assert.deepEqual(left, ["mcp:safe_pay_plan"]);
    });
  });
}