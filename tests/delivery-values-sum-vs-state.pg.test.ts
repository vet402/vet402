// ============================================================
// 2026-12-08.2: 3 値（delivery-values）の delivered と state の l1.delivered の和が合う。
// 202 の後に結果を取りに行って届いた行（raw_response_meta.asyncResult・fetchedAt が施行時刻以後）は両方で delivered。
// 施行時刻より前の取得・取りに行っていない 202・HTTP なしは、両方で delivered に入らず l1.settledResultUnseen に入る。
// Run: TEST_DATABASE_URL=postgres://$USER@localhost:5432/vet402test \
//   npx tsx --test --test-concurrency=1 --test-force-exit tests/delivery-values-sum-vs-state.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("delivery values sum vs state pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("delivery.csv・export.csv の delivered の和 = state の l1.delivered（202 の後に届いた行を含む）", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { loadDeliveryExportRows, deliveryCsvValuesFromRow } = await import("@/lib/observatory/delivery-export");
    const { readLedgerExportRows } = await import("@/lib/observatory/ledger-export");
    const { getObservatoryStats } = await import("@/lib/observatory/reader");
    const db = getDb()!;

    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: "sum-vs-state.example/api",
        resourceUrl: "https://sum-vs-state.example/api",
        network: "eip155:8453",
        method: "GET",
        payTo: `0x${"a".repeat(40)}`,
      })
      .returning();
    const at = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    let seq = 0;
    const tx = () => `0x${(++seq).toString(16).padStart(64, "0")}`;
    const seeds: { http: number | null; body?: boolean | null; meta?: Record<string, unknown> }[] = [
      { http: 200, body: true },
      { http: 202, meta: { asyncResult: { delivered: true, fetchedAt: "2026-12-08T07:00:00.000Z" } } },
      { http: 202, meta: { asyncResult: { delivered: true, fetchedAt: "2026-12-07T07:00:00.000Z" } } },
      { http: 202 },
      { http: null },
      { http: 500 },
    ];
    for (const s of seeds) {
      await db.insert(schema.x402L1Purchases).values({
        endpointId: ep.id,
        status: "settled",
        httpStatusPaid: s.http,
        txHash: tx(),
        attemptedAt: at,
        network: "eip155:8453",
        spentUnits: "1000",
        amountUnits: "1000",
        settlementVerified: true,
        payer: `0x${"b".repeat(40)}`,
        ...(s.body !== undefined ? { payloadNonEmpty: s.body } : {}),
        ...(s.meta ? { rawResponseMeta: s.meta } : {}),
      });
    }

    const stats = await getObservatoryStats();
    assert.equal(stats.l1.delivered, 2, "state l1.delivered: 200 と、施行後に届いた 202");
    assert.equal(stats.l1.settledResultUnseen, 3, "state l1.settledResultUnseen: 施行前の取得・取っていない 202・HTTP なし");

    const del = await loadDeliveryExportRows(db, 30);
    const csvDelivered = del.rows.filter((r) => deliveryCsvValuesFromRow(r).delivery === "delivered").length;
    assert.equal(csvDelivered, stats.l1.delivered, "delivery.csv の delivered の和");

    const led = await readLedgerExportRows(db, { kind: "rolling_days", days: 30 }, { includeDelivery: true });
    const ledDelivered = led.rows.filter((r) => (r as Record<string, unknown>).delivery === "delivered").length;
    assert.equal(ledDelivered, stats.l1.delivered, "export.csv の delivered の和");
    for (const r of led.rows) assert.ok(!("async_result_delivered" in (r as Record<string, unknown>)), "補助列は出さない");
  });
}
