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
        priceAsset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        status: "active",
        lastSeenAt: new Date(),
      })
      .returning();

    const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000);
    let tx = 0;
    const mk = async (network: string | null, http: number, payTo = "0x1111111111111111111111111111111111111111") => {
      await db.insert(schema.x402L1Purchases).values({
        endpointId: ep.id,
        attemptedAt: daysAgo(tx + 1),
        status: "settled",
        network,
        httpStatusPaid: http,
        payloadNonEmpty: true,
        payTo,
        txHash: `0x${(++tx).toString(16).padStart(64, "0")}`,
        amountUnits: "7000",
        spentUnits: "7000",
      });
    };
    await mk("eip155:8453", 200);
    await mk("eip155:42220", 200, "0xcelo-payto");
    await mk("base", 500);
    await mk("stellar:pubnet", 200);
    await db.insert(schema.x402L1Purchases).values({
      endpointId: ep.id,
      attemptedAt: daysAgo(2),
      status: "settled",
      network: null,
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      payTo: "0xnul",
      txHash: `0x${"ab".padStart(64, "0")}`,
      amountUnits: "7000",
      spentUnits: "7000",
    });
    await mk("Acme:1", 200);
    await mk("acme:1", 200);

    const snap = await readDeliverySellersFeedSnapshot(db);
    const rows = snap.rows.filter((r) => r.url === url);
    assert.equal(rows.length, 5, "Base/Celo/Stellar/Acme rows (legacy base merges with eip155:8453)");
    const byNet = new Map(rows.map((r) => [r.network, r]));
    assert.equal(byNet.get("eip155:8453")!.paid_attempts_30d, 2, "base spelling counts on Base chain row");
    assert.equal(byNet.get("eip155:42220")!.delivered_30d, 1);
    assert.equal(byNet.get("stellar:pubnet")!.delivered_30d, 1);
    assert.equal(rows.some((r) => r.network === null), false, "null paid chain rows stay out of the public feed");
    const acmePaid = rows
      .filter((r) => r.network === "Acme:1" || r.network === "acme:1")
      .reduce((n, r) => n + r.paid_attempts_30d, 0);
    assert.equal(acmePaid, 2);
    assert.equal(byNet.get("eip155:42220")!.last_delivered_pay_to_30d, "0xcelo-payto");
    const allows = (net: string) => byNet.get(net)!.policy_allows;
    assert.ok(allows("eip155:42220").some((a) => a.network === "eip155:42220" && a.pay_to === "0xcelo-payto"));
    assert.ok(!allows("eip155:8453").some((a) => a.pay_to === "0xcelo-payto" || a.network === "eip155:42220"));
    assert.notEqual(byNet.get("eip155:8453")!.last_delivered_tx_30d, byNet.get("eip155:42220")!.last_delivered_tx_30d);
    const paidSum = rows.reduce((n, r) => n + r.paid_attempts_30d, 0);
    assert.equal(paidSum, 6);
    assert.ok(!rows.some((r) => r.network === "eip155:8453" && r.paid_attempts_30d === 4), "no mixed-chain row");
    assert.ok(byNet.get("eip155:8453")!.price_usd !== null);
    assert.equal(byNet.get("eip155:42220")!.price_usd, null);
  });
}