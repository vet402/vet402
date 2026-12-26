// Run: dropdb --if-exists vouch_rop; createdb -T vouch_test vouch_rop
//   TEST_DATABASE_URL=postgres://localhost/vouch_rop \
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

  test("listHistoricalUnrecordedTxsFromRuns: Solana 大小は別件・Stellar/EVM は折る", async (t) => {
    const { listHistoricalUnrecordedTxsFromRuns } = await import("@/lib/settlements/payer-reconcile-runs");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    const solSig =
      "5Kd3NBUJKP4kD87vTss9HDqH8kBWcNnpr6nYgKxFG7wz".padEnd(87, "x");
    const solLower = solSig.toLowerCase();
    const evmTx =
      "0x00000000000000000000000000000000000000000000000000000000000000a1";
    const evmUpper =
      "0x00000000000000000000000000000000000000000000000000000000000000A1";
    const stellarTx =
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const stellarUpper = stellarTx.toUpperCase();
    const q = (s: string) => s.replaceAll("'", "''");
    await t.test("setup", async () => {
      await db.execute(sql`TRUNCATE payer_reconcile_runs`);
      await db.execute(
        sql.raw(`
        INSERT INTO payer_reconcile_runs (ran_at, ok, total_unrecorded, total_pending, window_from, window_to, chains_json)
        VALUES
          ('2026-11-20T10:00:00.000Z', false, 1, 0, '2026-11-18T00:00:00.000Z', '2026-11-20T00:00:00.000Z',
            jsonb_build_array(jsonb_build_object(
              'status', 'ok', 'network', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', 'payer', 'SoPayer',
              'unrecorded', 1, 'unrecordedTxs', jsonb_build_array('${q(solSig)}'),
              'windowFrom', '2026-11-18T00:00:00.000Z', 'windowTo', '2026-11-20T00:00:00.000Z'
            ))),
          ('2026-11-21T10:00:00.000Z', false, 1, 0, '2026-11-18T00:00:00.000Z', '2026-11-21T00:00:00.000Z',
            jsonb_build_array(jsonb_build_object(
              'status', 'ok', 'network', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', 'payer', 'SoPayer',
              'unrecorded', 1, 'unrecordedTxs', jsonb_build_array('${q(solLower)}'),
              'windowFrom', '2026-11-18T00:00:00.000Z', 'windowTo', '2026-11-21T00:00:00.000Z'
            ))),
          ('2026-11-20T11:00:00.000Z', false, 1, 0, '2026-11-18T00:00:00.000Z', '2026-11-20T00:00:00.000Z',
            jsonb_build_array(jsonb_build_object(
              'status', 'ok', 'network', 'stellar:pubnet', 'payer', 'GPAYER',
              'unrecorded', 1, 'unrecordedTxs', jsonb_build_array('${q(stellarTx)}'),
              'windowFrom', '2026-11-18T00:00:00.000Z', 'windowTo', '2026-11-20T00:00:00.000Z'
            ))),
          ('2026-11-22T10:00:00.000Z', false, 1, 0, '2026-11-20T00:00:00.000Z', '2026-11-22T00:00:00.000Z',
            jsonb_build_array(jsonb_build_object(
              'status', 'ok', 'network', 'stellar:pubnet', 'payer', 'GPAYER',
              'unrecorded', 1, 'unrecordedTxs', jsonb_build_array('${q(stellarUpper)}'),
              'windowFrom', '2026-11-20T00:00:00.000Z', 'windowTo', '2026-11-22T00:00:00.000Z'
            ))),
          ('2026-11-20T12:00:00.000Z', false, 1, 0, '2026-11-18T00:00:00.000Z', '2026-11-20T00:00:00.000Z',
            jsonb_build_array(jsonb_build_object(
              'status', 'ok', 'network', 'eip155:8453', 'payer', '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd',
              'unrecorded', 1, 'unrecordedTxs', jsonb_build_array('${q(evmTx)}'),
              'windowFrom', '2026-11-18T00:00:00.000Z', 'windowTo', '2026-11-20T00:00:00.000Z'
            ))),
          ('2026-11-23T10:00:00.000Z', false, 1, 0, '2026-11-20T00:00:00.000Z', '2026-11-23T00:00:00.000Z',
            jsonb_build_array(jsonb_build_object(
              'status', 'ok', 'network', 'eip155:8453', 'payer', '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd',
              'unrecorded', 1, 'unrecordedTxs', jsonb_build_array('${q(evmUpper)}'),
              'windowFrom', '2026-11-20T00:00:00.000Z', 'windowTo', '2026-11-23T00:00:00.000Z'
            )))
      `),
      );
    });
    const rows = await listHistoricalUnrecordedTxsFromRuns();
    const sol = rows.filter((r) => r.network.startsWith("solana:"));
    const st = rows.filter((r) => r.network.startsWith("stellar:"));
    const evm = rows.filter((r) => r.network.startsWith("eip155:"));
    assert.equal(sol.length, 2);
    assert.equal(st.length, 1);
    assert.equal(st[0]?.firstSeenAt, "2026-11-20T11:00:00.000Z");
    assert.equal(evm.length, 1);
    assert.equal(evm[0]?.firstSeenAt, "2026-11-20T12:00:00.000Z");
    await db.execute(sql`TRUNCATE payer_reconcile_runs`);
  });
}