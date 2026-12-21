// ============================================================
// catalog sync の持ち主移動で、prior の declared_input が NULL かつ今回の宣言が無いとき、
// NULL（まだ読んでいない）のまま残す。更新側は syncCatalog と upsertCatalogCursorPage の 2 か所。
//
// Run: TEST_DATABASE_URL=postgres://localhost/vet402_retestgrade_1221 \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/catalog-sync-declared-input-null.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("catalog sync declared_input NULL preservation (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const accept = {
    scheme: "exact",
    network: "eip155:8453",
    amount: "1000",
    asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    payTo: "0x1111111111111111111111111111111111111111",
  };

  test("catalog sync keeps declared_input NULL on both transfer updates when the snapshot declares nothing", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { parseCatalogItem } = await import("@/lib/observatory/catalog-source");
    const { syncCatalog, upsertCatalogCursorPage } = await import("@/lib/observatory/catalog-sync");
    const db = getDb()!;

    const pack = (items: ReturnType<typeof parseCatalogItem>[]) => ({
      items,
      totalCount: items.length,
      fetchedCount: items.length,
      complete: true,
    });
    const undeclaredCdp = (resource: string) =>
      parseCatalogItem({
        resource,
        description: "from cdp",
        accepts: [accept],
        extensions: { bazaar: { info: { input: { method: "GET" } } } },
      });

    await t.test("syncCatalog の持ち主移動: prior NULL・宣言なし → NULL のまま", async () => {
      await db.execute(sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_delisting_events`);
      const url = "https://null-move.example/v1";
      const item = undeclaredCdp(url);
      assert.deepEqual(item.declaredInput, { query: "empty", body: "empty" });
      assert.equal(item.declaredQueryParams ?? null, null);
      await db.insert(schema.x402Endpoints).values({
        resourceKey: item.resourceKey,
        resourceUrl: url,
        source: "circle_discovery",
        method: "GET",
        network: "eip155:8453",
        payTo: accept.payTo,
        status: "active",
        declaredSchema: { type: "object" },
        declaredInput: null,
      });
      await syncCatalog({
        fetchResult: pack([
          parseCatalogItem({
            resource: "https://other-circle.example/v1",
            metadata: { method: "GET", description: "circle other" },
            accepts: [accept],
          }),
        ]),
        today: "2027-04-01",
        source: "circle_discovery",
      });
      await syncCatalog({ fetchResult: pack([item]), today: "2027-04-01", source: "cdp_bazaar" });
      const rows = await db.select().from(schema.x402Endpoints).where(sql`resource_key = ${item.resourceKey}`);
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.source, "cdp_bazaar");
      assert.equal(rows[0]?.declaredInput, null, "syncCatalog transfer must keep unread NULL");
    });

    await t.test("upsertCatalogCursorPage の持ち主移動: prior NULL・宣言なし → NULL のまま", async () => {
      await db.execute(sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_delisting_events`);
      const url = "https://null-cursor.example/v1";
      const item = undeclaredCdp(url);
      assert.deepEqual(item.declaredInput, { query: "empty", body: "empty" });
      await db.insert(schema.x402Endpoints).values({
        resourceKey: item.resourceKey,
        resourceUrl: url,
        source: "circle_discovery",
        method: "GET",
        network: "eip155:8453",
        payTo: accept.payTo,
        status: "active",
        declaredSchema: { type: "object" },
        declaredInput: null,
      });
      await upsertCatalogCursorPage([item], {
        now: new Date("2027-04-02T00:00:00.000Z"),
        passSeq: 1,
        circle: { keys: new Set<string>(), latestComplete: true, absenceProven: true },
      });
      const rows = await db.select().from(schema.x402Endpoints).where(sql`resource_key = ${item.resourceKey}`);
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.source, "cdp_bazaar");
      assert.equal(rows[0]?.declaredInput, null, "cursor transfer must keep unread NULL");
    });
  });
}
