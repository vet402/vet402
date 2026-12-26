// chain-counts: 窓の購入を払ったチェーンごとに sellers.json 行を作る（DB）。
// Run: TEST_DATABASE_URL=postgres://…/vouch_chn npx tsx --test --test-force-exit --test-concurrency=1 tests/delivery-sellers-chain-counts.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("chain counts feed (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("multi-chain listing: one row per paid chain, totals unchanged", async () => {
    const schema = await import("@/lib/db/schema");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { canonicalUrl, endpointHash, resourceId } = await import("@/lib/ids/canonical");
    const { readDeliverySellersFeedSnapshot } = await import("@/lib/delivery/sellers-feed");
    const { CATALOG_SOURCE } = await import("@/lib/observatory/catalog-source");
    const db = getDb()!;

    await db.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases`);

    const url = "https://chain-split.example/api";
    const c = canonicalUrl(url)!;
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: "chain-split.example/api",
        resourceUrl: url,
        canonicalUrl: c.url,
        resourceId: resourceId("GET", c.url),
        endpointHash: endpointHash(c.url),
        source: CATALOG_SOURCE,
        method: "GET",
        network: "eip155:8453",
        payTo: "0x1111111111111111111111111111111111111111",
        priceAmount: "7000",
        status: "active",
        lastSeenAt: new Date(),
      })
      .returning();

    const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000);
    let tx = 0;
    const mk = async (network: string, http: number) => {
      await db.insert(schema.x402L1Purchases).values({
        endpointId: ep.id,
        attemptedAt: daysAgo(tx + 1),
        status: "settled",
        network,
        httpStatusPaid: http,
        payloadNonEmpty: true,
        payTo: "0x1111111111111111111111111111111111111111",
        txHash: `0x${(++tx).toString(16).padStart(64, "0")}`,
        amountUnits: "7000",
        spentUnits: "7000",
      });
    };
    await mk("eip155:8453", 200);
    await mk("eip155:42220", 200);
    await mk("base", 500);
    await mk("stellar:pubnet", 200);

    const snap = await readDeliverySellersFeedSnapshot(db);
    const rows = snap.rows.filter((r) => r.url === url);
    assert.equal(rows.length, 3, "Base/Celo/Stellar rows (legacy base merges with eip155:8453)");
    const byNet = new Map(rows.map((r) => [r.network, r]));
    assert.equal(byNet.get("eip155:8453")!.paid_attempts_30d, 2, "base spelling counts on Base chain row");
    assert.equal(byNet.get("eip155:42220")!.delivered_30d, 1);
    assert.equal(byNet.get("stellar:pubnet")!.delivered_30d, 1);
    const paidSum = rows.reduce((n, r) => n + r.paid_attempts_30d, 0);
    assert.equal(paidSum, 4);
    assert.ok(!rows.some((r) => r.network === "eip155:8453" && r.paid_attempts_30d === 4), "no mixed-chain row");
  });
}