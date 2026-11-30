// Run: TEST_DATABASE_URL=postgres://localhost/vt_reliability npx tsx --test --test-force-exit --test-concurrency=1 tests/reliability-report.pg.test.ts
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("reliability report (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const HOST = "reliability-al8.example";
  const PAY_TO = "0xdeaddeaddeaddeaddeaddeaddeaddeaddead0a11";
  const SELLER_PAY_TO = "0xbeefbeefbeefbeefbeefbeefbeefbeefbeef0001";

  async function cleanup() {
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const db = getDb()!;
    await db.execute(sql`
      DELETE FROM x402_l1_purchases WHERE endpoint_id IN (
        SELECT id FROM x402_endpoints WHERE resource_key LIKE ${HOST + "/%"}
      )
    `);
    await db.execute(sql`DELETE FROM x402_endpoints WHERE resource_key LIKE ${HOST + "/%"}`);
    await db.execute(sql`DELETE FROM x402_payer_refund_transfers WHERE tx_hash LIKE '0xreliabilityrefund%'`);
  }

  before(cleanup);
  after(cleanup);

  test("30d report matches windowed l1 aggregate and counts refunds", async () => {
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { readReliabilityReportUncached, readReliabilityL1TotalsForWindow, RELIABILITY_WINDOW_DAYS } =
      await import("@/lib/reliability/report");
    const { isExcludedPayTo } = await import("@/lib/sellers/refunds");
    const db = getDb()!;

    // CI の DB は他の試験と共有なので、この試験で入れた行の分だけを前後の差で確かめる。
    const before30 = await readReliabilityL1TotalsForWindow(db, RELIABILITY_WINDOW_DAYS);
    const beforeAll = await readReliabilityL1TotalsForWindow(db, null);
    const beforeReport = await readReliabilityReportUncached(RELIABILITY_WINDOW_DAYS, new Date());
    const beforeRefunds = beforeReport.status === "ok" && beforeReport.refunds ? beforeReport.refunds.refundTransfers : 0;
    const beforeRefundUnits = beforeReport.status === "ok" && beforeReport.refunds ? BigInt(beforeReport.refunds.refundedUnits) : 0n;

    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: `${HOST}/a`,
        resourceUrl: `https://${HOST}/a`,
        network: "eip155:8453",
        method: "GET",
        status: "active",
        priceAmount: "1000",
        payTo: PAY_TO,
      })
      .returning();

    const purchases = [
      {
        status: "settled" as const,
        http: 200,
        at: "now() - interval '5 days'",
        payTo: PAY_TO,
      },
      {
        status: "settled" as const,
        http: 500,
        at: "now() - interval '3 days'",
        payTo: PAY_TO,
      },
      {
        status: "settled" as const,
        http: 404,
        at: "now() - interval '2 days'",
        payTo: PAY_TO,
      },
      {
        status: "settle_failed" as const,
        http: null,
        at: "now() - interval '1 days'",
        payTo: PAY_TO,
      },
      {
        status: "settled" as const,
        http: 200,
        at: "now() - interval '40 days'",
        payTo: PAY_TO,
      },
    ];

    for (let i = 0; i < purchases.length; i++) {
      const p = purchases[i]!;
      await db.execute(sql`
        INSERT INTO x402_l1_purchases (
          endpoint_id, network, status, pay_to, amount_units, spent_units,
          attempted_at, http_status_paid, payload_non_empty
        )
        SELECT ${ep.id}::uuid, 'eip155:8453', ${p.status}, ${p.payTo}, '1000', '1000',
               ${sql.raw(p.at)}, ${p.http}, ${p.http === 200 ? sql`true` : sql`false`}
      `);
    }

    // 売り手の受取財布（vet402 が払った PAY_TO）からの送金は返金に数え、払ったことの無い番地からの送金は数えない。
    for (const [i, from] of [PAY_TO, SELLER_PAY_TO].entries()) {
      await db.execute(sql`
        INSERT INTO x402_payer_refund_transfers (
          chain, tx_hash, log_index, from_address, to_address, asset, amount,
          block_number, block_time
        ) VALUES (
          'eip155:8453', ${"0xreliabilityrefund0" + i}, 0, ${from}, '0x0000000000000000000000000000000000000001',
          '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', '500000',
          1, now() - interval '4 days'
        )
      `);
    }

    const fixedNow = new Date("2026-11-30T12:00:00.000Z");
    const report = await readReliabilityReportUncached(RELIABILITY_WINDOW_DAYS, fixedNow);
    assert.equal(report.status, "ok");
    if (report.status !== "ok") return;

    // 受け入れ基準: state の l1 と同じ定義。窓を外すと /api/v1/observatory/state の l1 と同じ数になる。
    const { getObservatoryStats } = await import("@/lib/observatory/reader");
    const state = (await getObservatoryStats()).l1;
    const all = await readReliabilityL1TotalsForWindow(db, null);
    assert.equal(all.attempts, state.attempts);
    assert.equal(all.settled, state.settled);
    assert.equal(all.delivered, state.delivered);
    assert.equal(all.inconclusive, state.inconclusive);
    assert.equal(all.inconclusiveSettled, state.inconclusiveSettled);
    assert.equal(all.settledNotDelivered, state.settledNotDelivered);

    // 窓の中は、40日前の行を除いた同じ定義の数（この試験で入れた行の差で確かめる）。
    const before40 = await readReliabilityL1TotalsForWindow(db, 99_999);
    assert.equal(before40.attempts, all.attempts);
    assert.equal(all.attempts - beforeAll.attempts, 5, "five rows inserted in all");
    assert.equal(report.totals.attempts - before30.attempts, 4, "the 40-day row stays out of the window");
    assert.equal(report.totals.delivered - before30.delivered, 1);
    assert.equal(report.totals.settled - before30.settled, 3);
    assert.equal(report.totals.inconclusiveSettled - before30.inconclusiveSettled, 1);
    assert.equal(report.totals.settledNotDelivered - before30.settledNotDelivered, 1);

    assert.ok(report.refunds);
    assert.equal(report.refunds!.refundTransfers - beforeRefunds, 1, "only the transfer from a payTo vet402 paid counts");
    assert.equal(BigInt(report.refunds!.refundedUnits) - beforeRefundUnits, 500000n);
    assert.ok(!isExcludedPayTo(PAY_TO));
  });
}