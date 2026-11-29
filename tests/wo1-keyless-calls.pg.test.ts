// WO-1（2026-11-29）: 呼び手ごとの回数と、週を閉じるときの上位1の回数 — TEST_DATABASE_URL required.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("keyless caller calls (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("calls are counted per caller and the week close keeps total and top-1, then deletes rows", async () => {
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const { rowsOf } = await import("@/lib/settlements/upsert");
    const { recordKeylessCallerVisit } = await import("@/lib/api/keyless-callers");
    const { closeCompletedKeylessWeeks } = await import("@/lib/api/keyless-callers-close");
    const { readWeeklyCallers } = await import("@/lib/api/client-usage-public");
    const { utcWeekStart, addUtcWeeks } = await import("@/lib/api/keyless-week");

    const db = getDb()!;
    for (const f of ["2026-11-16-keyless-callers-and-badge-fetches.sql", "2026-11-30-keyless-caller-calls.sql"]) {
      await db.execute(sql.raw(readFileSync(join(process.cwd(), "scripts/sql", f), "utf8")));
    }
    await db.execute(
      sql`TRUNCATE keyless_week_salts, keyless_caller_days, keyless_carry_bits, keyless_caller_weekly RESTART IDENTITY`,
    );

    const now = new Date("2026-11-10T12:00:00.000Z");
    const week = utcWeekStart(now);
    for (let i = 0; i < 3; i++) await recordKeylessCallerVisit("203.0.113.1", "curl/8.4.0", now);
    await recordKeylessCallerVisit("203.0.113.2", "curl/8.4.0", now);

    const live = rowsOf<{ calls: number }>(
      await db.execute(sql`SELECT calls::int FROM keyless_caller_days WHERE week_start = ${week}::date ORDER BY calls DESC`),
    );
    assert.deepEqual(live.map((r) => r.calls), [3, 1], "same caller same day adds to calls");

    const open = await readWeeklyCallers(db, "2026-11-01");
    const openWeek = open.find((w) => w.weekStart === week);
    assert.equal(openWeek?.keylessCallers, 2);
    assert.equal(openWeek?.top1Share, 0.75);

    await closeCompletedKeylessWeeks(new Date(`${addUtcWeeks(week, 1)}T01:00:00.000Z`));
    const weekly = rowsOf<{ callers: number; total_calls: number; top1_calls: number }>(
      await db.execute(
        sql`SELECT callers::int, total_calls::int, top1_calls::int FROM keyless_caller_weekly WHERE week_start = ${week}::date`,
      ),
    );
    assert.deepEqual(weekly[0], { callers: 2, total_calls: 4, top1_calls: 3 });
    const left = rowsOf<{ n: number }>(
      await db.execute(sql`SELECT count(*)::int AS n FROM keyless_caller_days WHERE week_start = ${week}::date`),
    );
    assert.equal(left[0]?.n, 0, "closed week rows are still deleted");

    const closed = await readWeeklyCallers(db, "2026-11-01");
    assert.equal(closed.find((w) => w.weekStart === week)?.top1Share, 0.75, "closed week keeps the share");
  });

  test("keyedCallers leaves out vet402's own keys, live or deleted", async () => {
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const { rowsOf } = await import("@/lib/settlements/upsert");
    const { readWeeklyCallers } = await import("@/lib/api/client-usage-public");

    const db = getDb()!;
    // A day no other pg test writes, so rows from other files do not mix in.
    const day = "2025-03-12";
    const week = "2025-03-10"; // UTC Monday of 2025-03-12
    await db.execute(sql`DELETE FROM decision_usage_daily WHERE day = ${day}::date`);
    const key = async (hash: string, relation: string) =>
      rowsOf<{ id: string }>(
        await db.execute(
          sql`INSERT INTO api_keys (key_hash, plan, owner_relation) VALUES (${hash}, 'free', ${relation}) RETURNING id::text AS id`,
        ),
      )[0]!.id;
    const self = await key(`wo1-self-live-${Date.now()}`, "self");
    const external = await key(`wo1-external-${Date.now()}`, "external");
    const deletedSelf = "00000000-0000-4000-8000-000000000a1a";
    await db.execute(sql`INSERT INTO decision_usage_daily (day, api_key_id, chain, count) VALUES (${day}::date, ${self}::uuid, 'eip155:8453', 5)`);
    await db.execute(sql`INSERT INTO decision_usage_daily (day, api_key_id, chain, count) VALUES (${day}::date, ${external}::uuid, 'eip155:8453', 2)`);
    await db.execute(
      sql`INSERT INTO decision_usage_daily (day, api_key_id, chain, count, relation_snapshot)
          VALUES (${day}::date, ${deletedSelf}::uuid, 'eip155:8453', 9, 'self')`,
    );

    const weeks = await readWeeklyCallers(db, "2025-03-01");
    assert.equal(weeks.find((w) => w.weekStart === week)?.keyedCallers, 1, "only the external key counts");
  });
}
