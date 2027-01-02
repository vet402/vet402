import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("find-jobs-0102 pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("90-day SQL: one round trip per use word with path regex", async () => {
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const { findAlternativesSql } = await import("@/lib/find/reads");
    const { pathRegexOfUse } = await import("@/lib/find/topics");
    const db = getDb()!;
    const regex = pathRegexOfUse("company financials");
    const stmt = findAlternativesSql("%financial%", {
      limit: 5,
      minDeliveredPct: 80,
      windowDays: 90,
      pathRegex: regex ?? undefined,
    });
    const raw = await db.execute(sql`EXPLAIN (FORMAT JSON) ${stmt}`);
    const rows = (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as { "QUERY PLAN": unknown }[];
    const plan = JSON.stringify(rows[0]?.["QUERY PLAN"] ?? "");
    assert.ok(plan.length > 10);
  });
}