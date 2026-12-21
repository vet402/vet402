// 同じ URL が cdp_bazaar と seller_well_known にあるとき、売り手頁の件数と L1 候補が二重にならないこと。
// Run: env -u DATABASE_URL TEST_DATABASE_URL=postgres://localhost/vet402_manifest_1221 \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/seller-well-known-dedupe.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("seller well-known dedupe (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("同じ resource_key の bazaar 行と well-known 行は売り手頁で1件、L1 候補も1件", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { readSellerBoard, readSellerDetail } = await import("@/lib/sellers/reader");
    const { l1TargetsSqlBuilders } = await import("@/lib/observatory/l1-runner");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);

    const key = "dup.example/api";
    const url = "https://dup.example/api";
    const payTo = "0x1111111111111111111111111111111111111111";
    const accepts = JSON.stringify([
      { scheme: "exact", network: "eip155:8453", amount: "1000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo },
    ]);
    await db.execute(sql`
      INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset, raw_accepts, status)
      VALUES
        (${key}, ${url}, 'cdp_bazaar', 'GET', 'eip155:8453', ${payTo}, '1000', '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', ${accepts}::jsonb, 'active'),
        (${key}, ${url}, 'seller_well_known', 'GET', 'eip155:8453', ${payTo}, '1000', '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', ${accepts}::jsonb, 'active')
    `);
    await db.execute(sql`
      INSERT INTO x402_l0_probes (endpoint_id, method, verdict, probed_at)
      SELECT id, 'GET', 'pass', now() FROM x402_endpoints WHERE resource_key = ${key}
    `);

    const board = await readSellerBoard(db, false);
    const seller = board.sellers.find((s) => s.host === "dup.example");
    assert.equal(seller?.listings, 1, "seller board counts the URL once");
    const detail = await readSellerDetail(db, "dup.example");
    assert.ok(detail);
    assert.equal(detail.listings.length, 1, "seller page lists the URL once");

    const { targetsSql } = l1TargetsSqlBuilders({
      limit: 20,
      laneExclusions: [],
      firstPurchasesSelectable: true,
      censusFirstSelectable: true,
    });
    const raw = await db.execute(targetsSql(false));
    const rows = (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as { resource_url: string; source: string }[];
    const hits = rows.filter((r) => r.resource_url === url);
    assert.equal(hits.length, 1, "L1 selects the URL once");
    assert.equal(hits[0]?.source, "cdp_bazaar");
  });
}
