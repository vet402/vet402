// ============================================================
// Keeta レーン — DB への取り込みと export.csv への反映（Postgres）。
//
// Run: TEST_DATABASE_URL=postgres:///vouch_test npx tsx --test --test-force-exit --test-concurrency=1 \
//   tests/keeta-lane-ingest.pg.test.ts
// ============================================================
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { deliveredPredicate } from "@/lib/observatory/delivery";
import { EXPORT_CSV_COLUMNS } from "@/lib/observatory/export-columns";
import { SOLANA_MAINNET_CAIP2 } from "@/lib/observatory/sol402-payer";
import { notSellerRetestRequestSourceSql } from "@/lib/observatory/seller-retest-requests";
import { settlementSourceSql } from "@/lib/observatory/settlement-source";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const FIXTURE_DIR = join(__dirname, "fixtures/keeta-lane");
const EXPECT_PUBLISHED = 133;

if (!TEST_DB) {
  test("keeta lane ingest (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("ingest: 133 rows; Solana settled/delivered unchanged", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const {
      KEETA_CAIP2,
      KEETA_LANE_ENDPOINT_SOURCE,
      ingestKeetaLaneRemeasure,
      keetaLanePublicCounts,
      loadKeetaRemeasureDir,
    } = await import("@/lib/observatory/keeta-lane-ingest");
    const { getObservatoryStats } = await import("@/lib/observatory/reader");

    const db = getDb()!;
    const rows = loadKeetaRemeasureDir(FIXTURE_DIR);
    const expect = keetaLanePublicCounts(rows);
    assert.equal(expect.published, EXPECT_PUBLISHED);

    const solanaBefore = await db.execute(sql`
      SELECT
        count(*)::int AS attempts,
        count(*) FILTER (WHERE status = 'settled')::int AS settled,
        count(*) FILTER (WHERE ${sql.raw(deliveredPredicate())})::int AS delivered
      FROM x402_l1_purchases WHERE network = ${SOLANA_MAINNET_CAIP2}
    `);
    const solBefore = (Array.isArray(solanaBefore) ? solanaBefore[0] : (solanaBefore as { rows: Record<string, number>[] }).rows[0]) as {
      attempts: number;
      settled: number;
      delivered: number;
    };

    await t.test("reset Keeta L1 purchases", async () => {
      await db.execute(sql`DELETE FROM x402_l1_purchases WHERE network = ${KEETA_CAIP2}`);
    });

    const statsBeforeIngest = await getObservatoryStats();

    const first = await ingestKeetaLaneRemeasure(db, rows);
    assert.equal(first.scanned, expect.published);
    assert.equal(first.inserted, expect.published);
    assert.equal(first.skipped, 0);

    const second = await ingestKeetaLaneRemeasure(db, rows);
    assert.equal(second.inserted, 0);
    assert.equal(second.skipped, expect.published);

    const solanaAfter = await db.execute(sql`
      SELECT
        count(*)::int AS attempts,
        count(*) FILTER (WHERE status = 'settled')::int AS settled,
        count(*) FILTER (WHERE ${sql.raw(deliveredPredicate())})::int AS delivered
      FROM x402_l1_purchases WHERE network = ${SOLANA_MAINNET_CAIP2}
    `);
    const solAfter = (Array.isArray(solanaAfter) ? solanaAfter[0] : (solanaAfter as { rows: Record<string, number>[] }).rows[0]) as {
      attempts: number;
      settled: number;
      delivered: number;
    };
    assert.deepEqual(solAfter, solBefore, "Solana aggregates must not change when Keeta lane ingest runs");

    const statsAfterIngest = await getObservatoryStats();
    assert.equal(statsAfterIngest.activeEndpoints, statsBeforeIngest.activeEndpoints, "vet402_keeta_lane must not inflate L0 active count");
    assert.equal(statsAfterIngest.totalEndpoints, statsBeforeIngest.totalEndpoints, "vet402_keeta_lane must not inflate listed total");

    const state = await getObservatoryStats();
    const keeta = state.l1.byChain.find((c) => c.network === KEETA_CAIP2);
    assert.ok(keeta, "l1.byChain includes Keeta");
    assert.equal(keeta!.settled, expect.settled);
    assert.equal(keeta!.delivered, expect.delivered);
    assert.equal(keeta!.attempts, expect.published);
    assert.equal(expect.settled, 132);

    await t.test("vet402_keeta_lane endpoints fail listing exclusion predicate", async () => {
      const hit = await db.execute(sql`
        SELECT count(*)::int AS n FROM x402_endpoints e
        WHERE e.source = ${KEETA_LANE_ENDPOINT_SOURCE} AND ${notSellerRetestRequestSourceSql()}
      `);
      const hitRow = (Array.isArray(hit) ? hit[0] : (hit as { rows: Record<string, unknown>[] }).rows[0]) as { n: number };
      assert.equal(hitRow.n, 0);
    });

    await t.test("settlement_source is vet402_index on every settled Keeta row (not organic demand)", async () => {
      const meta = await db.execute(sql`
        SELECT count(*)::int AS n
        FROM x402_l1_purchases pu
        WHERE pu.network = ${KEETA_CAIP2} AND pu.status = 'settled'
          AND ${sql.raw(settlementSourceSql("pu"))} = 'vet402_index'
      `);
      const metaRow = (Array.isArray(meta) ? meta[0] : (meta as { rows: Record<string, unknown>[] }).rows[0]) as { n: number };
      const n = metaRow.n;
      assert.equal(n, expect.settled);
    });

    const savedProxy = process.env.PROXY_HEADER_SOURCE;
    process.env.PROXY_HEADER_SOURCE = "generic";
    try {
      const { GET } = await import("@/app/api/v1/observatory/export.csv/route");
      const res = await GET(
        new NextRequest(`https://vet402.com/api/v1/observatory/export.csv?days=366`, {
          headers: { "x-forwarded-for": "203.0.113.120" },
        }),
      );
      assert.equal(res.status, 200);
      const lines = (await res.text()).split("\n").filter((l) => l.length > 0);
      assert.equal(lines[0], EXPORT_CSV_COLUMNS.join(","), "export header unchanged");
      const data = lines.slice(1);
      const keetaRows = data.filter((row) => row.includes(KEETA_CAIP2));
      assert.equal(keetaRows.length, expect.published, "export.csv includes every Keeta attempt");
      const vet402Index = keetaRows.filter((row) => row.includes(",vet402_index,")).length;
      assert.equal(vet402Index, expect.settled, "export settlement_source vet402_index on settled Keeta rows");
      const settleFailed = keetaRows.filter((row) => row.includes(",settle_failed,")).length;
      assert.equal(settleFailed, 1, "unsettled-flag sent row stays visible as settle_failed");
    } finally {
      if (savedProxy === undefined) delete process.env.PROXY_HEADER_SOURCE;
      else process.env.PROXY_HEADER_SOURCE = savedProxy;
    }
  });
}