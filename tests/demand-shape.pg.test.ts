// demand_shape DB 読み出し: test を除き none だけを母集団にする。
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
if (!TEST_DB) {
  test("demand_shape pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("getSettlementWindowData: test を除き demandRows は none のみ", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { getSettlementWindowData } = await import("@/lib/settlements/census");
    const { demandShapeOf } = await import("@/lib/settlements/demand-shape");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE settlements, settlement_daily`);

    const ep = "00000000-0000-4000-8000-00000000d501";
    const payerA = "eip155:8453:0x0000000000000000000000000000000000000a01";
    const payerB = "eip155:8453:0x0000000000000000000000000000000000000a02";
    const vet = "eip155:8453:0x0000000000000000000000000000000000000abc";
    const payee = "eip155:8453:0x0000000000000000000000000000000000000pay";

    await db.execute(sql`
      INSERT INTO settlements (chain, tx_hash, purchase_id, payer_id, payee_id, endpoint_id, block_time, attribution, wash_flag, source, amount)
      VALUES
        ('eip155:8453', '0xds1', 'ds:1', ${payerA}, ${payee}, ${ep}::uuid, now(), 'unmatched', 'none', 'chain_index', '50'),
        ('eip155:8453', '0xds2', 'ds:2', ${payerB}, ${payee}, ${ep}::uuid, now(), 'unmatched', 'none', 'chain_index', '50'),
        ('eip155:8453', '0xds3', 'ds:3', ${vet}, ${payee}, ${ep}::uuid, now(), 'confirmed', 'test', 'l1_purchase', '99')
    `);

    const win = await getSettlementWindowData({ endpointId: ep }, 30);
    assert.equal(win.test, 1);
    assert.equal(win.real, 2);
    assert.deepEqual(
      win.demandRows.map((r) => r.payer).sort(),
      [payerA, payerB].sort(),
    );
    const shape = demandShapeOf(win.demandRows, win.test, 30);
    assert.equal(shape.excluded_vet402_settlements, 1);
    assert.equal(shape.settlements, 2);
    assert.equal(shape.hhi, 0.5);
  });
}