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

  // 2026-12-08: 盲検の判定を (payer_id, wash_flag) で畳んだ後に当てても、答えは行ごとに当てていた時と同じ。
  // 盲検の財布（CAIP 接頭辞つきの LIKE 一致・大文字小文字の違いも）を外し、日次の行・額の無い行の扱いも変えない。
  test("getSettlementWindowData: 盲検の財布を畳んだ後に外しても、行ごとに外した時と同じ数と需要の形", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { getSettlementWindowData } = await import("@/lib/settlements/census");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE settlements, settlement_daily`);
    await db.execute(sql`TRUNCATE x402_l1_purchases, x402_endpoints CASCADE`);

    const ep = "00000000-0000-4000-8000-00000000d502";
    const payee = "eip155:8453:0x0000000000000000000000000000000000000pay";
    const a = "eip155:8453:0x0000000000000000000000000000000000000a01";
    const b = "eip155:8453:0x0000000000000000000000000000000000000a02";
    const blindWallet = "0x00000000000000000000000000000000000b11Nd";
    const blindCaip = `eip155:8453:${blindWallet.toLowerCase()}`;
    const blindPlain = "0x00000000000000000000000000000000000b22nd";

    const { rowsOf } = await import("@/lib/settlements/upsert");
    const [blindEp] = rowsOf<{ id: string }>(await db.execute(sql`
      INSERT INTO x402_endpoints (resource_key, resource_url, method, network)
      VALUES ('blind-src', 'https://blind.example/x', 'GET', 'eip155:8453') RETURNING id::text AS id
    `));
    await db.execute(sql`
      INSERT INTO x402_l1_purchases (endpoint_id, status, attempted_at, payer, blind_until)
      VALUES (${blindEp.id}::uuid, 'settled', now(), ${blindWallet}, now() + interval '7 days'),
             (${blindEp.id}::uuid, 'settled', now(), ${blindPlain.toUpperCase()}, now() + interval '7 days'),
             (${blindEp.id}::uuid, 'settled', now(), ${b}, now() - interval '1 day')
    `);

    // a: 3 行（うち 1 行は額なし）・b: 2 行＋日次 4 件・盲検（CAIP）: 5 行・盲検（素の財布）: 1 行・payer なし: 1 行・test: 1 行。
    await db.execute(sql`
      INSERT INTO settlements (chain, tx_hash, purchase_id, payer_id, payee_id, endpoint_id, block_time, attribution, wash_flag, source, amount)
      VALUES
        ('eip155:8453', '0xbw1', 'bw:1', ${a}, ${payee}, ${ep}::uuid, now(), 'unmatched', 'none', 'chain_index', '10'),
        ('eip155:8453', '0xbw2', 'bw:2', ${a}, ${payee}, ${ep}::uuid, now(), 'unmatched', 'none', 'chain_index', '15'),
        ('eip155:8453', '0xbw3', 'bw:3', ${a}, ${payee}, ${ep}::uuid, now(), 'unmatched', 'none', 'chain_index', 'n/a'),
        ('eip155:8453', '0xbw4', 'bw:4', ${b}, ${payee}, ${ep}::uuid, now(), 'unmatched', 'none', 'chain_index', '7'),
        ('eip155:8453', '0xbw5', 'bw:5', ${b}, ${payee}, ${ep}::uuid, now(), 'unmatched', 'none', 'chain_index', '8'),
        ('eip155:8453', '0xbw6', 'bw:6', ${blindCaip}, ${payee}, ${ep}::uuid, now(), 'unmatched', 'none', 'chain_index', '1'),
        ('eip155:8453', '0xbw7', 'bw:7', ${blindCaip}, ${payee}, ${ep}::uuid, now(), 'unmatched', 'none', 'chain_index', '1'),
        ('eip155:8453', '0xbw8', 'bw:8', ${blindCaip}, ${payee}, ${ep}::uuid, now(), 'unmatched', 'none', 'chain_index', '1'),
        ('eip155:8453', '0xbw9', 'bw:9', ${blindCaip}, ${payee}, ${ep}::uuid, now(), 'unmatched', 'test', 'chain_index', '1'),
        ('eip155:8453', '0xbwa', 'bw:a', ${blindCaip}, ${payee}, ${ep}::uuid, now(), 'unmatched', 'none', 'chain_index', '1'),
        ('eip155:8453', '0xbwb', 'bw:b', ${blindPlain}, ${payee}, ${ep}::uuid, now(), 'unmatched', 'none', 'chain_index', '1'),
        ('eip155:8453', '0xbwc', 'bw:c', NULL, ${payee}, ${ep}::uuid, now(), 'unmatched', 'none', 'chain_index', '3'),
        ('eip155:8453', '0xbwd', 'bw:d', ${a}, ${payee}, ${ep}::uuid, now(), 'confirmed', 'test', 'l1_purchase', '99'),
        ('eip155:8453', '0xbwe', 'bw:e', ${a}, ${payee}, ${ep}::uuid, now() - interval '40 days', 'unmatched', 'none', 'chain_index', '5')
    `);
    await db.execute(sql`
      INSERT INTO settlement_daily (day, chain, payee_id, payer_id, endpoint_id, wash_flag, source, attribution, n, amount_sum)
      VALUES (((now() AT TIME ZONE 'UTC')::date - 3), 'eip155:8453', ${payee}, ${b}, ${ep}::uuid, 'none', 'chain_index', 'unmatched', 4, 100),
             (((now() AT TIME ZONE 'UTC')::date - 3), 'eip155:8453', ${payee}, ${blindCaip}, ${ep}::uuid, 'none', 'chain_index', 'unmatched', 9, 9)
    `);

    const win = await getSettlementWindowData({ endpointId: ep }, 30);
    // 公開の行: a 3＋b 2＋b 日次 4＋payer なし 1 ＝ real 10、test は a の 1（盲検の test 行は外れる）。
    assert.equal(win.real, 10);
    assert.equal(win.test, 1);
    assert.equal(win.raw, 11);
    assert.equal(win.measurement, 0);
    assert.equal(win.uniquePayersReal, 2);
    assert.deepEqual(
      win.demandRows.map((r) => ({ payer: r.payer, n: r.n, amount: r.amountUnits === null ? null : r.amountUnits.toString() })),
      [
        { payer: a, n: 3, amount: null },
        { payer: b, n: 6, amount: "115" },
      ],
    );
  });
}