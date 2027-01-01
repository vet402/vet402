// createdb -T tpl0102 cur_sread
// TEST_DATABASE_URL=postgres://localhost/cur_sread timeout 300 npx tsx --test --test-force-exit --test-concurrency=1 tests/shared-listing-payee.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { sql } from "drizzle-orm";
import { rowsOf } from "@/lib/settlements/upsert";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("shared listing payee (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const PAYEE = "eip155:8453:0xsharedreadpayee000000000000000000000001";
  const PAY_TO = "0xsharedreadpayee000000000000000000000001";
  const ASSET = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
  const AMOUNT = "10000";

  async function insertEndpoint(
    db: { execute: (q: ReturnType<typeof sql>) => Promise<unknown> },
    i: number,
    over: { resource_id?: string; price_amount?: string | null; network?: string; status?: string; payee_id?: string | null; price_asset?: string } = {},
  ): Promise<string> {
    const rid = over.resource_id ?? `res-${i.toString(16).padStart(16, "0")}`;
    const rows = rowsOf<{ id: string }>(
      await db.execute(sql`
      INSERT INTO x402_endpoints (
        resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset,
        status, canonical_url, resource_id, endpoint_hash, payee_id
      ) VALUES (
        ${`key-${i}`}, ${`https://ex.example/${i}`}, 'test', 'GET', ${over.network ?? "eip155:8453"}, ${PAY_TO},
        ${over.price_amount === undefined ? AMOUNT : over.price_amount}, ${over.price_asset ?? ASSET},
        ${over.status ?? "active"}, ${`https://ex.example/${i}`}, ${rid}, ${`hash${i.toString(16).padStart(56, "0")}`},
        ${over.payee_id === undefined ? PAYEE : over.payee_id}
      ) RETURNING id::text AS id
    `),
    );
    return rows[0]!.id;
  }

  test("別 resource・同額は共有", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sharedListingPayeeForEndpoint } = await import("@/lib/decision/shared-listing-payee");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints`);
    const a = await insertEndpoint(db, 1);
    await insertEndpoint(db, 2);
    assert.equal(await sharedListingPayeeForEndpoint(db, a), true);
  });

  test("同じ resource_id の重複行だけでは共有でない", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sharedListingPayeeForEndpoint } = await import("@/lib/decision/shared-listing-payee");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints`);
    const rid = "res-same-resource-id";
    const a = await insertEndpoint(db, 10, { resource_id: rid });
    await insertEndpoint(db, 11, { resource_id: rid });
    assert.equal(await sharedListingPayeeForEndpoint(db, a), false);
  });

  test("base と eip155:8453 は共有", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sharedListingPayeeForEndpoint } = await import("@/lib/decision/shared-listing-payee");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints`);
    const a = await insertEndpoint(db, 20, { network: "base" });
    await insertEndpoint(db, 21, { network: "eip155:8453" });
    assert.equal(await sharedListingPayeeForEndpoint(db, a), true);
  });

  test("資産の大文字小文字・額違い・inactive 兄弟", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sharedListingPayeeForEndpoint } = await import("@/lib/decision/shared-listing-payee");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints`);
    const a = await insertEndpoint(db, 30, { price_asset: ASSET.toUpperCase() });
    await insertEndpoint(db, 31, { price_asset: ASSET.toLowerCase() });
    assert.equal(await sharedListingPayeeForEndpoint(db, a), true);
    await db.execute(sql`TRUNCATE x402_endpoints`);
    const b = await insertEndpoint(db, 32);
    await insertEndpoint(db, 33, { price_amount: "20000" });
    assert.equal(await sharedListingPayeeForEndpoint(db, b), false);
    await db.execute(sql`TRUNCATE x402_endpoints`);
    const c = await insertEndpoint(db, 34);
    await insertEndpoint(db, 35, { status: "delisted" });
    assert.equal(await sharedListingPayeeForEndpoint(db, c), false);
  });

  test("payee_id null は null", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sharedListingPayeeForEndpoint } = await import("@/lib/decision/shared-listing-payee");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints`);
    const a = await insertEndpoint(db, 40, { payee_id: null });
    assert.equal(await sharedListingPayeeForEndpoint(db, a), null);
  });

  test("8万行スキャン: 50ms 以内と EXPLAIN", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sharedListingPayeeForEndpoint } = await import("@/lib/decision/shared-listing-payee");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints`);
    const uniquePayee = "eip155:8453:0xworstcasescan0000000000000000000001";
    const uniquePayTo = "0xworstcasescan0000000000000000000001";
    const ownAmount = "999999";
    await db.execute(sql`
      INSERT INTO x402_endpoints (
        resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset,
        status, canonical_url, resource_id, endpoint_hash, payee_id
      )
      SELECT
        'bulk-' || g::text, 'https://b.example/' || g::text, 'test', 'GET', 'eip155:8453', ${uniquePayTo},
        ${AMOUNT}, ${ASSET}, 'active', 'https://b.example/' || g::text,
        'res-bulk-' || lpad(g::text, 12, '0'), lpad(to_hex(g), 64, '0'), ${uniquePayee}
      FROM generate_series(1, 80000) AS g
    `);
    await db.execute(sql`
      INSERT INTO x402_endpoints (
        resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset,
        status, canonical_url, resource_id, endpoint_hash, payee_id
      )
      SELECT
        'other-' || g::text, 'https://o.example/' || g::text, 'test', 'GET', 'eip155:8453',
        '0xother' || lpad(to_hex(g), 32, '0'), ${AMOUNT}, ${ASSET}, 'active', 'https://o.example/' || g::text,
        'res-other-' || g::text, lpad('o' || to_hex(g), 64, '0'),
        'eip155:8453:0xother' || lpad(to_hex(g), 32, '0')
      FROM generate_series(1, 270000) AS g
    `);
    const ownId = rowsOf<{ id: string }>(
      await db.execute(sql`
      INSERT INTO x402_endpoints (
        resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset,
        status, canonical_url, resource_id, endpoint_hash, payee_id
      ) VALUES (
        'own-worst', 'https://w.example/own', 'test', 'GET', 'eip155:8453', ${uniquePayTo}, ${ownAmount},
        ${ASSET}, 'active', 'https://w.example/own', 'res-own-worst', ${"h".repeat(64)}, ${uniquePayee}
      ) RETURNING id::text AS id
    `),
    );
    const endpointId = ownId[0]!.id;
    const t0 = performance.now();
    const shared = await sharedListingPayeeForEndpoint(db, endpointId);
    const ms = performance.now() - t0;
    assert.equal(shared, null, "上限で打ち切り");
    assert.ok(ms < 50, `elapsed ${ms.toFixed(1)}ms`);
    const plan = rowsOf<{ "QUERY PLAN": string }>(
      await db.execute(sql`
      EXPLAIN (ANALYZE, BUFFERS)
      SELECT EXISTS (
        SELECT 1 FROM x402_endpoints s
        INNER JOIN x402_endpoints m ON m.id = ${endpointId}::uuid
        WHERE s.payee_id IS NOT DISTINCT FROM m.payee_id AND m.payee_id IS NOT NULL
          AND m.status = 'active' AND s.status = 'active' AND s.id <> m.id
          AND m.resource_id IS NOT NULL AND s.resource_id IS NOT NULL
          AND s.resource_id <> m.resource_id
          AND m.price_amount IS NOT NULL
          AND s.price_amount IS NOT DISTINCT FROM m.price_amount
        LIMIT 1
      )
    `),
    );
    console.log("EXPLAIN shared-listing-payee worst-case ms=" + ms.toFixed(2));
    for (const row of plan) console.log(row["QUERY PLAN"]);
  });
}