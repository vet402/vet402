// 盲検行の payer / tx_hash が公開読み手から漏れないこと（Integrity 1.3 PR1）。
// Run: TEST_DATABASE_URL=postgres://localhost/vet402_test npx tsx --test tests/blind-public-surfaces-1201.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("blind public surfaces (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const BLIND_PAYER = "0x000000000000000000000000000000000000b101";
  const BLIND_TX = "0x000000000000000000000000000000000000b201";
  const OPEN_PAYER = "0x000000000000000000000000000000000000c101";
  const OPEN_TX = "0x000000000000000000000000000000000000c201";
  const RETIRED_PAYER = "0x000000000000000000000000000000000000d101";
  const RETIRED_TX = "0x000000000000000000000000000000000000d201";

  test("surfaces hide active blind payer and tx; show open and retired-blind rows", async (t) => {
    const schema = await import("@/lib/db/schema");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;

    await db.execute(sql`
      ALTER TABLE x402_l1_purchases ADD COLUMN IF NOT EXISTS blind_until timestamptz NULL;
      ALTER TABLE x402_l1_purchases ADD COLUMN IF NOT EXISTS blind_salt text NULL;
    `);
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases CASCADE`);

    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: "blind.example/api",
        resourceUrl: "https://blind.example/api",
        network: "eip155:8453",
        method: "GET",
      })
      .returning();

    const future = new Date(Date.now() + 7 * 86_400_000);
    const past = new Date(Date.now() - 7 * 86_400_000);

    await db.insert(schema.x402L1Purchases).values([
      {
        endpointId: ep.id,
        status: "settled",
        network: "eip155:8453",
        payer: BLIND_PAYER,
        txHash: BLIND_TX,
        blindUntil: future,
        blindSalt: "salt-blind",
        spentUnits: "1000",
        attemptedAt: new Date("2026-12-20T10:00:00Z"),
      },
      {
        endpointId: ep.id,
        status: "settled",
        network: "eip155:8453",
        payer: OPEN_PAYER,
        txHash: OPEN_TX,
        spentUnits: "1000",
        attemptedAt: new Date("2026-12-20T11:00:00Z"),
      },
      {
        endpointId: ep.id,
        status: "settled",
        network: "eip155:8453",
        payer: RETIRED_PAYER,
        txHash: RETIRED_TX,
        blindUntil: past,
        blindSalt: "salt-old",
        spentUnits: "1000",
        attemptedAt: new Date("2026-12-20T12:00:00Z"),
      },
    ]);

    const { readLedgerExportRows } = await import("@/lib/observatory/ledger-export");
    const { loadDeliveryExportRows } = await import("@/lib/observatory/delivery-export");
    const { readPublicWallets } = await import("@/lib/wallets/public-wallets");
    const { readL1Purchases } = await import("@/lib/mcp/reads");
    const { getEndpointPurchases } = await import("@/lib/observatory/reader");

    await t.test("export.csv", async () => {
      const { rows } = await readLedgerExportRows(db, { kind: "rolling_days", days: 30 });
      const blind = rows.find((r) => String(r.purchase_id).includes("b101") || r.tx_hash === BLIND_TX);
      const open = rows.find((r) => r.tx_hash === OPEN_TX);
      const retired = rows.find((r) => r.tx_hash === RETIRED_TX);
      assert.ok(!rows.some((r) => r.tx_hash === BLIND_TX));
      assert.equal(open?.tx_hash, OPEN_TX);
      assert.equal(retired?.tx_hash, RETIRED_TX);
      assert.ok(blind === undefined || blind.tx_hash === null || blind.tx_hash === "");
    });

    await t.test("delivery.csv", async () => {
      const { rows } = await loadDeliveryExportRows(db, 30);
      assert.ok(!rows.some((r) => r.payer === BLIND_PAYER || r.tx_hash === BLIND_TX));
      assert.ok(rows.some((r) => r.payer === OPEN_PAYER && r.tx_hash === OPEN_TX));
      assert.ok(rows.some((r) => r.payer === RETIRED_PAYER && r.tx_hash === RETIRED_TX));
    });

    await t.test("/wallets", async () => {
      const body = await readPublicWallets(db);
      const addrs = new Set(body.wallets.map((w) => w.address.toLowerCase()));
      assert.ok(!addrs.has(BLIND_PAYER.toLowerCase()));
      assert.ok(addrs.has(OPEN_PAYER.toLowerCase()));
      assert.ok(addrs.has(RETIRED_PAYER.toLowerCase()));
    });

    await t.test("MCP and endpoint purchases", async () => {
      const mcp = await readL1Purchases(db, ep.id);
      assert.ok(!mcp.some((r) => r.tx_hash === BLIND_TX));
      const epPurchases = await getEndpointPurchases(ep.id);
      assert.ok(epPurchases);
      assert.ok(!epPurchases!.purchases.some((p) => p.txHash === BLIND_TX));
      assert.ok(epPurchases!.purchases.some((p) => p.txHash === OPEN_TX));
      assert.ok(epPurchases!.purchases.some((p) => p.txHash === RETIRED_TX));
    });
  });
}