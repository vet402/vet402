// TEST_DATABASE_URL=postgres://localhost/cur_sread timeout 300 npx tsx --test --test-force-exit --test-concurrency=1 tests/resolve-tx-shared-listing.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { rowsOf } from "@/lib/settlements/upsert";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
if (!TEST_DB) {
  test("resolve tx shared listing (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const PAYEE = "eip155:8453:0xtxsharedpayee00000000000000000000001";
  const PAY_TO = "0xtxsharedpayee00000000000000000000001";
  const ASSET = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
  const AMOUNT = "10000";
  const PAYER = "0xexternal000000000000000000000000000001";

  async function insertEndpoint(
    db: { execute: (q: ReturnType<typeof sql>) => Promise<unknown> },
    i: number,
    over: { resource_id?: string } = {},
  ): Promise<{ id: string; rid: string }> {
    const { resourceId } = await import("@/lib/ids/canonical");
    const url = `https://tx-shared.example/${i}`;
    const rid = over.resource_id ?? resourceId("GET", url);
    const rows = rowsOf<{ id: string }>(
      await db.execute(sql`
      INSERT INTO x402_endpoints (
        resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset,
        status, canonical_url, resource_id, endpoint_hash, payee_id
      ) VALUES (
        ${`key-${i}`}, ${url}, 'test', 'GET', 'eip155:8453', ${PAY_TO},
        ${AMOUNT}, ${ASSET}, 'active', ${url}, ${rid}, ${`hash${i.toString(16).padStart(56, "0")}`},
        ${PAYEE}
      ) RETURNING id::text AS id
    `),
    );
    return { id: rows[0]!.id, rid };
  }

  async function seedExternalSettlement(endpointId: string, resourceIdHex: string, txHex: string) {
    const { buildRow, upsertSettlement } = await import("@/lib/settlements/upsert");
    await upsertSettlement(
      buildRow(
        {
          chain: "eip155:8453",
          txHash: txHex,
          asset: ASSET,
          amount: AMOUNT,
          payer: PAYER,
          payee: PAY_TO,
          blockTime: new Date(),
          source: "chain_index",
        },
        {
          attribution: "confirmed",
          washFlag: "none",
          resourceId: resourceIdHex,
          endpointId,
        },
      ),
    );
  }

  test("tx lookup: shared payTo drops resource and endpoint attribution", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { resolve, SHARED_LISTING_TX_NOTE } = await import("@/lib/resolve/lookup");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE settlements, x402_l1_purchases, x402_endpoints`);
    const a = await insertEndpoint(db, 1);
    await insertEndpoint(db, 2);
    const tx = `0x${"a".repeat(64)}`;
    await seedExternalSettlement(a.id, a.rid, tx);

    const r = await resolve(tx);
    assert.equal(r.query.kind, "tx");
    assert.equal(r.settlement?.amount, AMOUNT);
    assert.equal(r.settlement?.payee_id, PAYEE);
    assert.equal(r.settlement?.tx_hash, tx);
    assert.equal(r.resource, undefined);
    assert.equal(r.settlement?.endpoint_id, null);
    assert.equal(r.settlement?.resource_id, null);
    assert.equal(r.note, SHARED_LISTING_TX_NOTE);
  });

  test("tx lookup: a scan that hits its cap without a match does not say the seller repeats the price", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { resolve, SHARED_LISTING_TX_UNKNOWN_NOTE } = await import("@/lib/resolve/lookup");
    const { SHARED_LISTING_SIBLING_SCAN_CAP } = await import("@/lib/decision/shared-listing-payee");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE settlements, x402_l1_purchases, x402_endpoints`);
    const a = await insertEndpoint(db, 6);
    await db.execute(sql`
      INSERT INTO x402_endpoints (
        resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset,
        status, canonical_url, resource_id, endpoint_hash, payee_id
      )
      SELECT 'cap-' || n, 'https://tx-shared.example/cap/' || n, 'test', 'GET', 'eip155:8453', ${PAY_TO},
        (20000 + n)::text, ${ASSET}, 'active', 'https://tx-shared.example/cap/' || n,
        lpad(to_hex(n), 64, '0'), lpad(to_hex(n), 64, 'c'), ${PAYEE}
      FROM generate_series(1, ${SHARED_LISTING_SIBLING_SCAN_CAP + 1}) AS n
    `);
    const tx = `0x${"d".repeat(64)}`;
    await seedExternalSettlement(a.id, a.rid, tx);

    const r = await resolve(tx);
    assert.equal(r.resource, undefined);
    assert.equal(r.settlement?.endpoint_id, null);
    assert.equal(r.note, SHARED_LISTING_TX_UNKNOWN_NOTE);
  });

  test("tx lookup: non-shared listing keeps resource", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { resolve } = await import("@/lib/resolve/lookup");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE settlements, x402_l1_purchases, x402_endpoints`);
    const only = await insertEndpoint(db, 3);
    const tx = `0x${"b".repeat(64)}`;
    await seedExternalSettlement(only.id, only.rid, tx);

    const r = await resolve(tx);
    assert.equal(r.resource?.resource_id, only.rid);
    assert.equal(r.settlement?.endpoint_id, only.id);
    assert.equal(r.settlement?.resource_id, only.rid);
    assert.equal(r.note, undefined);
  });

  test("tx lookup: vet402 L1 purchase keeps resource even when payTo is shared", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { resolve } = await import("@/lib/resolve/lookup");
    const { ingestL1 } = await import("@/lib/settlements/ingest-l1");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE settlements, x402_l1_purchases, x402_endpoints`);
    const a = await insertEndpoint(db, 4);
    await insertEndpoint(db, 5);
    const tx = `0x${"c".repeat(64)}`;
    await db.execute(sql`
      INSERT INTO x402_l1_purchases (endpoint_id, status, network, asset, pay_to, amount_units, spent_units, payer, tx_hash)
      VALUES (${a.id}::uuid, 'settled', 'eip155:8453', ${ASSET}, ${PAY_TO}, ${AMOUNT}, ${AMOUNT}, '0x0000000000000000000000000000000000000abc', ${tx})
    `);
    await ingestL1();

    const r = await resolve(tx);
    assert.equal(r.resource?.resource_id, a.rid);
    assert.equal(r.settlement?.endpoint_id, a.id);
    assert.equal(r.settlement?.resource_id, a.rid);
    assert.equal(r.settlement?.wash_flag, "test");
    assert.equal(r.note, undefined);
  });

  test("tx lookup: a purchase vet402 has not published yet is not shown as the listing's", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { resolve, SHARED_LISTING_TX_NOTE } = await import("@/lib/resolve/lookup");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE settlements, x402_l1_purchases, x402_endpoints`);
    const a = await insertEndpoint(db, 7);
    await insertEndpoint(db, 8);
    const tx = `0x${"e".repeat(64)}`;
    await seedExternalSettlement(a.id, a.rid, tx);
    const insertPurchase = (blind: ReturnType<typeof sql>) => db.execute(sql`
      INSERT INTO x402_l1_purchases (endpoint_id, status, network, asset, pay_to, amount_units, spent_units, payer, tx_hash, blind_until)
      VALUES (${a.id}::uuid, 'settled', 'eip155:8453', ${ASSET}, ${PAY_TO}, ${AMOUNT}, ${AMOUNT}, '0x0000000000000000000000000000000000000abc', ${tx}, ${blind})
    `);
    await insertPurchase(sql`now() + interval '1 day'`);
    const held = await resolve(tx);
    assert.equal(held.resource, undefined);
    assert.equal(held.settlement?.endpoint_id ?? null, null);
    if (held.settlement) assert.equal(held.note, SHARED_LISTING_TX_NOTE);

    await db.execute(sql`UPDATE x402_l1_purchases SET blind_until = now() - interval '1 minute' WHERE tx_hash = ${tx}`);
    const shown = await resolve(tx);
    assert.equal(shown.settlement?.endpoint_id, a.id);
    assert.equal(shown.resource?.resource_id, a.rid);
  });
}
