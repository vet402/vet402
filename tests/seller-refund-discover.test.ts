// discoverSellerRefundPayTos: 偽 DB で空集合・返却形、PG では大文字ホスト segment と再実行。
import assert from "node:assert/strict";
import { test } from "node:test";
import { sellerHostResourceKeyMatches } from "@/lib/sellers/host";
import { __resetDiscoverRefundPayTosCacheForTests } from "@/lib/sellers/discover-cache";
import { discoverSellerRefundPayTos } from "@/lib/sellers/refund-reader";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

test("Shop.Example/v1 は shop.example の sellerHostResourceKeyWhere に一致する", () => {
  assert.ok(sellerHostResourceKeyMatches("Shop.Example/v1", "shop.example"));
});

test("discoverSellerRefundPayTos: 該当なしホストは空", async () => {
  __resetDiscoverRefundPayTosCacheForTests();
  const db = {
    execute: async () => ({ rows: [] }),
  } as never;
  const payTos = await discoverSellerRefundPayTos(db, "nohost-discover.example");
  assert.deepEqual(payTos, []);
});

test("discoverSellerRefundPayTos: settled 行の pay_to をそのまま返す", async () => {
  __resetDiscoverRefundPayTosCacheForTests();
  const pay = "0xcccccccccccccccccccccccccccccccccccccccc";
  const db = {
    execute: async () => ({ rows: [{ pay_to: pay }] }),
  } as never;
  const payTos = await discoverSellerRefundPayTos(db, "mock.example");
  assert.deepEqual(payTos, [pay]);
});

if (!TEST_DB) {
  test("discoverSellerRefundPayTos PG (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const DISCOVER_PAY = "0xdddddddddddddddddddddddddddddddddddddddd";
  const SHOP_HOST = "shop.example";
  const RESOURCE_KEY = "Shop.Example/v1";
  const SELLER_ROW_META = { requestBody: "declared", requestQuery: "empty" } as const;
  const SELLER_ROW_SCHEMA = { properties: { input: { properties: {} } } } as const;
  const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

  async function removeShopExampleRows() {
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const db = getDb()!;
    await db.execute(sql`
      DELETE FROM x402_l1_purchases
      WHERE endpoint_id IN (SELECT id FROM x402_endpoints WHERE resource_key = ${RESOURCE_KEY})
    `);
    await db.execute(sql`DELETE FROM x402_endpoints WHERE resource_key = ${RESOURCE_KEY}`);
  }

  test("discoverSellerRefundPayTos: 大文字ホスト segment の出品から pay_to を拾う", async () => {
    const schema = await import("@/lib/db/schema");
    const { getDb } = await import("@/lib/db/client");
    const { BASE_PAYER_PERIODS } = await import("@/lib/sellers/payers");
    const db = getDb()!;
    const payer = BASE_PAYER_PERIODS[1]!.address.toLowerCase();
    await removeShopExampleRows();
    try {
      const [ep] = await db
        .insert(schema.x402Endpoints)
        .values({
          resourceKey: RESOURCE_KEY,
          resourceUrl: "https://Shop.Example/v1",
          network: "eip155:8453",
          method: "GET",
          status: "active",
          priceAmount: "1000",
          declaredSchema: SELLER_ROW_SCHEMA,
        })
        .returning();
      await db.insert(schema.x402L1Purchases).values({
        endpointId: ep.id,
        status: "settled",
        network: "eip155:8453",
        payer,
        payTo: DISCOVER_PAY,
        asset: BASE_USDC,
        rawResponseMeta: SELLER_ROW_META,
        amountUnits: "1000",
        httpStatusPaid: 500,
        spentUnits: "1000",
        attemptedAt: new Date("2026-10-01T00:00:00Z"),
        txHash: `0xshopdiscover${"0".repeat(52)}`,
      });
      const first = await discoverSellerRefundPayTos(db, SHOP_HOST);
      const second = await discoverSellerRefundPayTos(db, SHOP_HOST);
      assert.deepEqual(first.sort(), [DISCOVER_PAY]);
      assert.deepEqual(second.sort(), first.sort());
    } finally {
      await removeShopExampleRows();
    }
  });

  test("discoverSellerRefundPayTos: 行を入れないホストは空（PG）", async () => {
    const { getDb } = await import("@/lib/db/client");
    const db = getDb()!;
    const payTos = await discoverSellerRefundPayTos(db, "absent-discover-host.example");
    assert.deepEqual(payTos, []);
  });
}