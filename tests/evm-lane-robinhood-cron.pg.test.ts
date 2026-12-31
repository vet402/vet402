// Robinhood EVM レーン定時取り込み — DB（冪等・同時2本・出品の古い上書き・見張り）。
//
// Run: TEST_DATABASE_URL=postgres://localhost/cur_lanein \
//   python3 .../memcap.py -- npx tsx --test --test-force-exit --test-concurrency=2 \
//   tests/evm-lane-robinhood-cron.pg.test.ts
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { handleIngestEvmLaneCron } from "@/app/api/cron/ingest-evm-lane/route";
import type { EvmLaneRootsFile } from "@/lib/observatory/evm-lane-ingest";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const FIXTURE = join(import.meta.dirname, "fixtures/evm-lane/robinhood-roots.json");

if (!TEST_DB) {
  test("evm lane robinhood cron (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("ingest: idempotent, concurrent pair, older record does not clobber listing payTo, watchdog fails when lagging", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const {
      EVM_LANE_ENDPOINT_SOURCE,
      evmLanePublicCountsFromRoots,
      ingestEvmLaneRobinhood,
      loadEvmLaneRootsJson,
      ROBINHOOD_CAIP2,
    } = await import("@/lib/observatory/evm-lane-ingest");
    const { latestPublishedRecordDay, runEvmLaneRobinhoodIngest } = await import(
      "@/lib/observatory/evm-lane-robinhood-cron"
    );

    const db = getDb()!;
    const roots = loadEvmLaneRootsJson(FIXTURE);
    const expect = evmLanePublicCountsFromRoots(roots);

    await t.test("reset Robinhood rows", async () => {
      await db.execute(sql`DELETE FROM x402_l1_purchases WHERE network = ${ROBINHOOD_CAIP2}`);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE source = ${EVM_LANE_ENDPOINT_SOURCE}`);
    });

    const first = await ingestEvmLaneRobinhood(db, roots);
    assert.equal(first.inserted, expect.published);
    assert.equal(first.invalidSkipped, 0);

    const second = await ingestEvmLaneRobinhood(db, roots);
    assert.equal(second.inserted, 0);
    assert.equal(second.skipped, expect.published);

    const [a, b] = await Promise.all([ingestEvmLaneRobinhood(db, roots), ingestEvmLaneRobinhood(db, roots)]);
    assert.equal(a.inserted, 0);
    assert.equal(b.inserted, 0);

    const { normalizeResourceKey } = await import("@/lib/observatory/catalog-source");
    const sample = roots.days[0]!.leaves[0]!.record!;
    const sampleKey = normalizeResourceKey(sample.resource);
    const payToBefore = await db.execute(sql`
      SELECT e.pay_to FROM x402_endpoints e
      WHERE e.resource_key = ${sampleKey} AND e.source = ${EVM_LANE_ENDPOINT_SOURCE}
      LIMIT 1
    `);
    const payRow = (Array.isArray(payToBefore) ? payToBefore[0] : (payToBefore as unknown as { rows: { pay_to: string }[] }).rows[0]) as {
      pay_to: string;
    };

    const oldOnly: EvmLaneRootsFile = {
      ...roots,
      days: [
        {
          day: "2026-09-01",
          leaves: [
            {
              record: {
                ...sample,
                at: "2026-09-01T00:00:00.000Z",
                payTo: "0x0000000000000000000000000000000000000001",
                settlementTx: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
              },
              verdict: { status: "delivered" },
            },
          ],
        },
      ],
    };
    await ingestEvmLaneRobinhood(db, oldOnly);
    const payToAfter = await db.execute(sql`
      SELECT e.pay_to FROM x402_endpoints e
      WHERE e.resource_key = ${sampleKey} AND e.source = ${EVM_LANE_ENDPOINT_SOURCE}
      LIMIT 1
    `);
    const payRowAfter = (Array.isArray(payToAfter) ? payToAfter[0] : (payToAfter as unknown as { rows: { pay_to: string }[] }).rows[0]) as {
      pay_to: string;
    };
    assert.equal(payRowAfter.pay_to.toLowerCase(), payRow.pay_to.toLowerCase(), "older ingest must not change listing payTo");

    const run = await runEvmLaneRobinhoodIngest(db, roots);
    assert.equal(run.publicLatestDay, latestPublishedRecordDay(roots));
    assert.equal(run.dbLatestDay, "2026-11-08");

    const saved = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "lane-ingest-pg";
    try {
      const lagRoots: EvmLaneRootsFile = {
        ...roots,
        days: [
          ...roots.days,
          {
            day: "2026-12-31",
            leaves: [
              {
                record: {
                  ...sample,
                  amountAtomic: "0",
                  at: "2026-12-31T12:00:00.000Z",
                  settlementTx: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
                },
                verdict: { status: "delivered" },
              },
            ],
          },
        ],
      };
      const lagRes = await handleIngestEvmLaneCron(
        new NextRequest("https://vet402.com/api/cron/ingest-evm-lane", {
          headers: { authorization: "Bearer lane-ingest-pg" },
        }),
        {
          acquireLease: async () => ({ acquired: true, release: async () => {} }),
          fetchRoots: async () => ({ ok: true, roots: lagRoots }),
        },
      );
      assert.equal(lagRes.status, 500);
      const lagBody = await lagRes.json();
      assert.equal(lagBody.ok, false);
      assert.equal(lagBody.error, "robinhood_ingest_lagging");
      assert.equal(lagBody.publicLatestDay, "2026-12-31");
    } finally {
      if (saved === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = saved;
    }
  });
}