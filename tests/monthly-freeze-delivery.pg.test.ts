// ============================================================
// 月次凍結の配達の 3 列（2026-11-30）。差分の試験:
//  - 凍結の delivery・delivery_reason・payload_non_empty は、同じ purchase_id の delivery.csv の値と同じ
//  - settled でない行は 3 列とも空
//  - 凍結の各行の先頭 21 セルは、export.csv の既定の列で直列化した行と同じ（末尾に足しただけ）
// 行の時刻は「今」の近くに置く（delivery.csv は now() からの窓なので、固定の日付だと 1 年後に落ちる）。
// Run: TEST_DATABASE_URL=postgres://localhost/vet402_test \
//   npx tsx --test --test-concurrency=1 --test-force-exit tests/monthly-freeze-delivery.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("monthly freeze delivery columns (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("monthly freeze delivery columns match delivery.csv", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const mf = await import("@/lib/observatory/monthly-freeze");
    const { readLedgerExportRows } = await import("@/lib/observatory/ledger-export");
    const { EXPORT_CSV_COLUMNS } = await import("@/lib/observatory/export-columns");
    const { loadDeliveryExportRows, deliveryCsvValuesFromRow } = await import("@/lib/observatory/delivery-export");
    const { splitCsvRecordsRaw } = await import("@/lib/reports/package-month");
    const db = getDb()!;

    await db.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases`);
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({ resourceKey: "fd.example/api", resourceUrl: "https://fd.example/api", network: "eip155:8453", method: "GET" } as never)
      .returning();

    // 月の境目をまたがないよう、今から 2 時間前の UTC 時刻を基点にし、その月を凍結する。
    const base = Date.now() - 2 * 3600_000;
    const month = new Date(base).toISOString().slice(0, 7);
    let seq = 0;
    const buy = (status: string, extra: Record<string, unknown> = {}) => {
      seq += 1;
      return db.insert(schema.x402L1Purchases).values({
        endpointId: ep.id,
        status,
        spentUnits: status === "settled" ? "1000" : "0",
        amountUnits: "1000",
        network: "eip155:8453",
        attemptedAt: new Date(base + seq * 1000),
        txHash: status === "settled" ? `0x${seq.toString(16).padStart(64, "0")}` : null,
        latencyMs: 100 + seq,
        ...extra,
      } as never);
    };
    await buy("settled", { httpStatusPaid: 200, payloadNonEmpty: true }); // delivered
    await buy("settled", { httpStatusPaid: 200, payloadNonEmpty: false }); // no_body_observed / empty_2xx
    await buy("settled", { httpStatusPaid: 200, payloadNonEmpty: null }); // delivered（記録なしは空にしない規則どおり）
    await buy("settled", { httpStatusPaid: 503 }); // no_body_observed / http_5xx
    await buy("settled", { httpStatusPaid: 202 }); // not_established / http_202
    await buy("settled", { httpStatusPaid: 402 }); // not_established / settled_4xx
    await buy("settled", { httpStatusPaid: null }); // not_established / no_http_status
    await buy("settle_failed", { httpStatusPaid: 500, payloadNonEmpty: false });
    await buy("settle_claimed", { httpStatusPaid: 200, payloadNonEmpty: true });

    const record = await mf.computeMonthlyFreezeFromDb(db, month);
    assert.deepEqual([...record.columns], [...mf.MONTHLY_FREEZE_COLUMNS_WITH_DELIVERY]);
    const cols = record.columns;
    const at = (name: string) => cols.indexOf(name);
    const records = splitCsvRecordsRaw(record.contentCsv);
    assert.equal(records.length, 9);

    const { rows: deliveryRows } = await loadDeliveryExportRows(db, 2);
    const byId = new Map(deliveryRows.map((r) => [r.purchase_id, deliveryCsvValuesFromRow(r)]));
    assert.equal(byId.size, 7, "delivery.csv carries the settled rows only");

    const seen = new Set<string>();
    for (const cells of records) {
      assert.equal(cells.length, cols.length);
      const id = cells[at("purchase_id")]!;
      const status = cells[at("status")]!;
      const d = byId.get(id);
      if (status === "settled") {
        assert.ok(d, `settled row ${id} is in delivery.csv`);
        assert.equal(cells[at("delivery")], String(d!.delivery));
        assert.equal(cells[at("delivery_reason")], String(d!.delivery_reason));
        assert.equal(cells[at("payload_non_empty")], String(d!.payload_non_empty));
        seen.add(String(d!.delivery));
      } else {
        assert.equal(d, undefined);
        assert.equal(cells[at("delivery")], "");
        assert.equal(cells[at("delivery_reason")], "");
        assert.equal(cells[at("payload_non_empty")], "");
      }
    }
    assert.deepEqual([...seen].sort(), ["delivered", "no_body_observed", "not_established"]);

    // 末尾に足しただけ: 先頭 21 セルは既定の列の直列化と同じ。
    const plain = await readLedgerExportRows(db, { kind: "utc_month", month });
    const plainBody = mf.serializeMonthlyLedgerExportBody(plain.rows, EXPORT_CSV_COLUMNS);
    const prefix = records.map((cells) => cells.slice(0, EXPORT_CSV_COLUMNS.length).join(",")).join("\n") + "\n";
    assert.equal(prefix, plainBody);
  });
}
