// 隠す行は公開面から行ごと消える。tx を空にして行を残すのは不合格。
// Run: TEST_DATABASE_URL=postgres:///vouch_test npx tsx --test tests/blind-public-surfaces-1201.pg.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("blind public surfaces (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const HOST = "blind1201.example";
  const REFUND_HOST = "blind1201refund.example";
  const BLIND_PAYER = "0x000000000000000000000000000000000000b101";
  const BLIND_TX = `0x${"b2".repeat(32)}`;
  const BLIND_NONCE = "0xblindnonce1201";
  const OPEN_PAYER = "0x000000000000000000000000000000000000c101";
  const OPEN_TX = `0x${"c2".repeat(32)}`;
  const OPEN_NONCE = "0xopennonce1201";
  const RETIRED_PAYER = "0x000000000000000000000000000000000000d101";
  const RETIRED_TX = `0x${"d2".repeat(32)}`;
  const BLIND_AT = "2026-11-20T12:00:00Z";
  const OPEN_AT = "2026-11-20T10:00:00Z";
  const RETIRED_AT = "2026-11-20T11:00:00Z";
  const REFUND_BLIND_TX = `0x${"b3".repeat(32)}`;
  const REFUND_OPEN_TX = `0x${"c3".repeat(32)}`;
  const PAY_TO = "0x000000000000000000000000000000000000e101";

  test("hidden rows are absent from public readers", async () => {
    const postgres = (await import("postgres")).default;
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const { sql } = await import("drizzle-orm");
    const schema = await import("@/lib/db/schema");
    const { __setDbForTests } = await import("@/lib/db/client");

    const client = postgres(TEST_DB, { max: 1, connect_timeout: 5, onnotice: () => {} });
    const db = drizzle(client, { schema });
    __setDbForTests(db);

    async function removeFixtures() {
      await db.execute(sql`
        DELETE FROM settlements
        WHERE purchase_id IN (${`eip155:8453:${BLIND_TX}`}, ${`eip155:8453:${OPEN_TX}`})
           OR lower(tx_hash) IN (${BLIND_TX}, ${OPEN_TX}, ${RETIRED_TX})
      `);
      await db.execute(sql`
        DELETE FROM x402_l1_purchases
        WHERE lower(tx_hash) IN (${BLIND_TX}, ${OPEN_TX}, ${RETIRED_TX}, ${REFUND_BLIND_TX}, ${REFUND_OPEN_TX})
      `);
      await db.execute(sql`
        DELETE FROM x402_payer_refund_transfers
        WHERE tx_hash IN (${REFUND_BLIND_TX}, ${REFUND_OPEN_TX})
      `);
      await db.execute(sql`
        DELETE FROM x402_l1_purchases
        WHERE endpoint_id IN (
          SELECT id FROM x402_endpoints
          WHERE resource_key LIKE ${`${HOST}/%`} OR resource_key LIKE ${`${REFUND_HOST}/%`}
        )
      `);
      await db.execute(sql`
        DELETE FROM x402_endpoints
        WHERE resource_key LIKE ${`${HOST}/%`} OR resource_key LIKE ${`${REFUND_HOST}/%`}
      `);
    }

    try {
    await db.execute(sql`
      ALTER TABLE x402_endpoints ADD COLUMN IF NOT EXISTS automated_access_prohibited boolean NOT NULL DEFAULT false;
      ALTER TABLE x402_l1_purchases ADD COLUMN IF NOT EXISTS blind_until timestamptz NULL;
      ALTER TABLE x402_l1_purchases ADD COLUMN IF NOT EXISTS blind_salt text NULL;
    `);
    await removeFixtures();

    const future = new Date(Date.now() + 7 * 86_400_000);
    const past = new Date(Date.now() - 7 * 86_400_000);
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: `${HOST}/api`,
        resourceUrl: `https://${HOST}/api`,
        network: "eip155:8453",
        method: "GET",
        status: "active",
        priceAmount: "1000",
      })
      .returning();

    const common = {
      endpointId: ep.id,
      status: "settled" as const,
      network: "eip155:8453",
      payTo: PAY_TO,
      amountUnits: "1000",
      spentUnits: "1000",
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      asset: "USDC",
    };
    await db.insert(schema.x402L1Purchases).values([
      {
        ...common,
        payer: BLIND_PAYER,
        txHash: BLIND_TX,
        authNonce: BLIND_NONCE,
        blindUntil: future,
        blindSalt: "salt-blind",
        attemptedAt: new Date(BLIND_AT),
      },
      {
        ...common,
        payer: OPEN_PAYER,
        txHash: OPEN_TX,
        authNonce: OPEN_NONCE,
        attemptedAt: new Date(OPEN_AT),
      },
      {
        ...common,
        payer: RETIRED_PAYER,
        txHash: RETIRED_TX,
        blindUntil: past,
        blindSalt: "salt-old",
        attemptedAt: new Date(RETIRED_AT),
      },
    ]);

    const { readLedgerExportRows } = await import("@/lib/observatory/ledger-export");
    const { loadDeliveryExportRows } = await import("@/lib/observatory/delivery-export");
    const { readPublicWallets } = await import("@/lib/wallets/public-wallets");
    const { readL1Purchases } = await import("@/lib/mcp/reads");
    const { getEndpointPurchases } = await import("@/lib/observatory/reader");
    const { readSellerDetail } = await import("@/lib/sellers/reader");
    const { loadSellerFacts } = await import("@/lib/decision/seller-facts");
    const { readKysSellerRecord } = await import("@/lib/kys/reader");
    const { readFindAlternatives } = await import("@/lib/find/reads");
    const { settlementByTx, resolve } = await import("@/lib/resolve/lookup");

    const exported = await readLedgerExportRows(db, { kind: "rolling_days", days: 30 });
    const exportBody = JSON.stringify(exported.rows);
    assert.equal(exportBody.includes(BLIND_TX), false);
    assert.equal(exportBody.includes(BLIND_PAYER), false);
    assert.equal(exportBody.includes(BLIND_AT), false);
    assert.equal(exported.rows.some((r) => r.tx_hash === OPEN_TX), true);
    assert.equal(exported.rows.some((r) => r.tx_hash === RETIRED_TX), true);

    const delivery = await loadDeliveryExportRows(db, 30);
    const deliveryBody = JSON.stringify(delivery.rows);
    assert.equal(deliveryBody.includes(BLIND_TX), false);
    assert.equal(deliveryBody.includes(BLIND_PAYER), false);
    assert.equal(delivery.rows.some((r) => r.tx_hash === OPEN_TX && r.payer === OPEN_PAYER), true);
    assert.equal(delivery.rows.some((r) => r.tx_hash === RETIRED_TX), true);

    const wallets = await readPublicWallets(db);
    const addrs = new Set(wallets.wallets.map((w) => w.address.toLowerCase()));
    assert.equal(addrs.has(BLIND_PAYER), false);
    assert.equal(addrs.has(OPEN_PAYER), true);
    assert.equal(addrs.has(RETIRED_PAYER), true);

    const mcp = await readL1Purchases(db, ep.id);
    assert.equal(mcp.some((r) => r.tx_hash === BLIND_TX), false);
    assert.equal(mcp.some((r) => r.tx_hash === OPEN_TX), true);
    const purchases = await getEndpointPurchases(ep.id);
    assert.ok(purchases);
    assert.equal(purchases.purchases.some((p) => p.txHash === BLIND_TX), false);
    assert.equal(purchases.purchases.some((p) => p.txHash === OPEN_TX), true);
    assert.equal(purchases.purchases.some((p) => p.txHash === RETIRED_TX), true);
    assert.equal(purchases.purchases.length, 2);

    const detail = await readSellerDetail(db, HOST);
    assert.ok(detail);
    const detailBody = JSON.stringify(detail);
    assert.equal(detailBody.includes(BLIND_NONCE), false);
    assert.equal(detailBody.includes(BLIND_TX), false);
    assert.equal(detailBody.includes(BLIND_PAYER), false);
    assert.equal(detailBody.includes(OPEN_NONCE), true);

    const facts = await loadSellerFacts(ep.id);
    assert.ok(facts);
    const factsBody = JSON.stringify(facts);
    assert.equal(factsBody.includes(BLIND_TX), false);
    assert.equal(factsBody.includes(BLIND_PAYER), false);
    assert.equal(factsBody.includes(BLIND_AT), false);
    assert.equal(factsBody.includes(RETIRED_TX), true);

    const kys = await readKysSellerRecord(db, HOST);
    assert.ok(kys);
    assert.equal(kys.l1.all_time.last_attempt_at?.startsWith("2026-11-20T11:00:00"), true);
    assert.equal(JSON.stringify(kys).includes(BLIND_AT), false);

    const found = await readFindAlternatives(db, `%${HOST}%`, { limit: 20, minDeliveredPct: 0, windowDays: 30 });
    const listing = found.listings.find((row) => row.resourceKey === `${HOST}/api`);
    assert.ok(listing);
    assert.equal(listing.lastAttemptAt, RETIRED_AT);

    await db.insert(schema.settlements).values([
      {
        chain: "eip155:8453",
        txHash: BLIND_TX,
        purchaseId: `eip155:8453:${BLIND_TX}`,
        payer: BLIND_PAYER,
        payerId: `eip155:8453:${BLIND_PAYER}`,
        payee: PAY_TO,
        source: "chain_index",
        washFlag: "none",
      },
      {
        chain: "eip155:8453",
        txHash: OPEN_TX,
        purchaseId: `eip155:8453:${OPEN_TX}`,
        payer: OPEN_PAYER,
        payerId: `eip155:8453:${OPEN_PAYER}`,
        payee: PAY_TO,
        source: "chain_index",
        washFlag: "none",
      },
    ]);
    assert.equal(await settlementByTx(BLIND_TX), null);
    const openSettlement = await settlementByTx(OPEN_TX);
    assert.equal(openSettlement?.tx_hash, OPEN_TX);
    const blindResolve = await resolve(BLIND_TX);
    assert.equal(blindResolve.settlement, undefined);
    assert.ok(blindResolve.settlement_not_found);
    const openResolve = await resolve(OPEN_TX);
    assert.equal(openResolve.settlement?.tx_hash, OPEN_TX);

    const { BASE_PAYER_PERIODS } = await import("@/lib/sellers/payers");
    const { readSellerRefundStats } = await import("@/lib/sellers/refund-reader");
    const { setIndexerCheckpoint } = await import("@/lib/db/owner-index");
    const { firstBlockAtOrAfter, BASE_BLOCK_TIME_SCHEDULE } = await import("@/lib/chain/block-clock");
    const ownPayer = BASE_PAYER_PERIODS[1]!.address.toLowerCase();
    const baseUsdc = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
    const sellerMeta = { requestBody: "declared", requestQuery: "empty" };
    const [refundEp] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: `${REFUND_HOST}/api`,
        resourceUrl: `https://${REFUND_HOST}/api`,
        network: "eip155:8453",
        method: "GET",
        status: "active",
        priceAmount: "1000",
        declaredSchema: { properties: { input: { properties: {} } } },
      })
      .returning();
    const fail = {
      endpointId: refundEp.id,
      status: "settled" as const,
      network: "eip155:8453",
      payTo: PAY_TO,
      asset: baseUsdc,
      rawResponseMeta: sellerMeta,
      amountUnits: "1000",
      spentUnits: "1000",
      httpStatusPaid: 500,
    };
    await db.insert(schema.x402L1Purchases).values([
      { ...fail, payer: ownPayer, txHash: `0x${"c4".repeat(32)}`, attemptedAt: new Date("2026-09-10T00:00:00Z") },
      { ...fail, payer: ownPayer, txHash: `0x${"c5".repeat(32)}`, attemptedAt: new Date("2026-09-15T00:00:00Z") },
      { ...fail, payer: ownPayer, txHash: `0x${"c6".repeat(32)}`, attemptedAt: new Date("2026-10-01T00:00:00Z") },
      { ...fail, payer: BLIND_PAYER, blindUntil: future, txHash: `0x${"b4".repeat(32)}`, attemptedAt: new Date("2026-09-12T00:00:00Z") },
      { ...fail, payer: BLIND_PAYER, blindUntil: future, txHash: `0x${"b5".repeat(32)}`, attemptedAt: new Date("2026-09-16T00:00:00Z") },
      { ...fail, payer: BLIND_PAYER, blindUntil: future, txHash: `0x${"b6".repeat(32)}`, attemptedAt: new Date("2026-10-02T00:00:00Z") },
    ]);
    await db.insert(schema.x402PayerRefundTransfers).values([
      {
        chain: "eip155:8453",
        txHash: REFUND_OPEN_TX,
        logIndex: 0,
        fromAddress: PAY_TO,
        toAddress: ownPayer,
        asset: baseUsdc,
        amount: "1000",
        blockNumber: 1n,
        blockTime: new Date("2026-10-05T00:00:00Z"),
      },
      {
        chain: "eip155:8453",
        txHash: REFUND_BLIND_TX,
        logIndex: 0,
        fromAddress: PAY_TO,
        toAddress: BLIND_PAYER,
        asset: baseUsdc,
        amount: "1000",
        blockNumber: 1n,
        blockTime: new Date("2026-10-05T00:00:00Z"),
      },
    ]);
    const through = firstBlockAtOrAfter(
      BASE_BLOCK_TIME_SCHEDULE,
      Math.floor(Date.parse("2026-12-01T00:00:00Z") / 1000),
    );
    await setIndexerCheckpoint("payer_refunds:eip155:8453", through);
    const refunds = await readSellerRefundStats(db, { host: REFUND_HOST });
    assert.ok(refunds);
    const refundBody = JSON.stringify(refunds);
    assert.equal(refundBody.includes(REFUND_BLIND_TX), false);
    assert.equal(refundBody.includes(BLIND_PAYER), false);
    assert.equal(refundBody.includes(REFUND_OPEN_TX), true);
    } finally {
      try {
        await removeFixtures();
      } finally {
        __setDbForTests(null);
        await client.end({ timeout: 5 });
      }
    }
  });
}
