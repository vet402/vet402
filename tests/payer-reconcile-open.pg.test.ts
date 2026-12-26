// Run: TEST_DATABASE_URL=postgres://localhost/vouch_reconcile_open_test \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/payer-reconcile-open.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("payer-reconcile-open pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("listHistoricalUnrecordedTxsFromRuns: jsonb から重複なし", async (t) => {
    const { listHistoricalUnrecordedTxsFromRuns } = await import("@/lib/settlements/payer-reconcile-runs");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await t.test("setup", async () => {
      await db.execute(sql`TRUNCATE payer_reconcile_runs`);
      await db.execute(sql`
        INSERT INTO payer_reconcile_runs (ran_at, ok, total_unrecorded, total_pending, window_from, window_to, chains_json)
        VALUES
          ('2026-11-20T10:00:00.000Z', false, 1, 0, '2026-11-18T00:00:00.000Z', '2026-11-20T00:00:00.000Z',
            jsonb_build_array(jsonb_build_object(
              'status', 'ok', 'network', 'stellar:pubnet', 'payer', 'GPAYER',
              'unrecorded', 1, 'unrecordedTxs', jsonb_build_array('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
              'windowFrom', '2026-11-18T00:00:00.000Z', 'windowTo', '2026-11-20T00:00:00.000Z'
            ))),
          ('2026-11-22T10:00:00.000Z', false, 1, 0, '2026-11-20T00:00:00.000Z', '2026-11-22T00:00:00.000Z',
            jsonb_build_array(jsonb_build_object(
              'status', 'ok', 'network', 'stellar:pubnet', 'payer', 'GPAYER',
              'unrecorded', 1, 'unrecordedTxs', jsonb_build_array('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
              'windowFrom', '2026-11-20T00:00:00.000Z', 'windowTo', '2026-11-22T00:00:00.000Z'
            )))
      `);
    });
    const rows = await listHistoricalUnrecordedTxsFromRuns();
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.firstSeenAt, "2026-11-20T10:00:00.000Z");
    assert.equal(rows[0]?.windowFrom, "2026-11-18T00:00:00.000Z");
    await db.execute(sql`TRUNCATE payer_reconcile_runs`);
  });
}