// ============================================================
// 同じ canonical URL・method の出品行が複数あるとき、maxPurchases は行をまたいで数える。
// ============================================================
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const PIN_URL = "https://dup-pin.example/api/resource";
const PIN_FROM = "2026-11-26T00:00:00.000Z";
const PIN_TO = "2026-12-07T23:59:59.999Z";
const INSIDE_MS = Date.parse("2026-11-27T12:00:00.000Z");

const TEST_PIN = {
  url: PIN_URL,
  method: "GET" as const,
  from: PIN_FROM,
  to: PIN_TO,
  reason: "pin-dup-test",
  requestedBy: "cursor",
  approvedAt: "2026-11-26T00:00:00.000Z",
  maxPurchases: 1,
};

if (!TEST_DB) {
  test("pinned purchase duplicate url (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  after(async () => {
    const { getDb } = await import("@/lib/db/client");
    const db = getDb() as unknown as { $client?: { end?: () => Promise<void> } } | null;
    await db?.$client?.end?.();
  });

  test("maxPurchases counts purchases across duplicate listing rows", async (t) => {
    const { loadActivePinnedPurchaseTargets } = await import("@/lib/observatory/pinned-purchases");
    const { BASE_USDC } = await import("@/lib/observatory/x402-payer");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");

    const db = getDb()!;
    const payTo = "0x" + "a".repeat(40);

    const rows = async <T extends Record<string, unknown>>(raw: unknown) =>
      (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[];

    const seedDupEndpoints = async () => {
      await db.execute(sql`TRUNCATE x402_l1_purchases, x402_endpoints CASCADE`);
      const a = await rows<{ id: string }>(
        await db.execute(sql`
          INSERT INTO x402_endpoints (resource_key, resource_url, method, network, pay_to, price_amount, price_asset, status, source)
          VALUES ('dup-pin.example/api/resource', ${PIN_URL}, 'GET', 'eip155:8453', ${payTo}, '3000', ${BASE_USDC}, 'active', 'cdp_bazaar')
          RETURNING id::text AS id
        `),
      );
      const b = await rows<{ id: string }>(
        await db.execute(sql`
          INSERT INTO x402_endpoints (resource_key, resource_url, method, network, pay_to, price_amount, price_asset, status, source)
          VALUES ('dup-pin.example/api/resource-alt', ${PIN_URL}, 'GET', 'eip155:8453', ${payTo}, '3000', ${BASE_USDC}, 'active', 'mpp_directory')
          RETURNING id::text AS id
        `),
      );
      return { older: a[0]!.id, newer: b[0]!.id };
    };

    await t.test("settled on first row: second active row is not a pin target", async () => {
      const { older, newer } = await seedDupEndpoints();
      await db.execute(sql`
        INSERT INTO x402_l1_purchases (endpoint_id, status, payer, network, asset, pay_to, amount_units, spent_units, attempted_at)
        VALUES (${older}::uuid, 'settled', '0xabc', 'eip155:8453', ${BASE_USDC}, ${payTo}, '3000', '3000', ${PIN_FROM}::timestamptz)
      `);
      const targets = await loadActivePinnedPurchaseTargets(db, INSIDE_MS, [TEST_PIN]);
      assert.equal(targets.length, 0, `expected no targets after 1 settled, got ids ${targets.map((x) => x.endpointId).join(",")}`);
      assert.notEqual(older, newer);
    });

    await t.test("settled on first row then inactive: newer active row still not bought", async () => {
      const { older, newer } = await seedDupEndpoints();
      await db.execute(sql`
        INSERT INTO x402_l1_purchases (endpoint_id, status, payer, network, asset, pay_to, amount_units, spent_units, attempted_at)
        VALUES (${older}::uuid, 'settled', '0xabc', 'eip155:8453', ${BASE_USDC}, ${payTo}, '3000', '3000', ${PIN_FROM}::timestamptz)
      `);
      await db.execute(sql`UPDATE x402_endpoints SET status = 'delisted' WHERE id = ${older}::uuid`);
      const targets = await loadActivePinnedPurchaseTargets(db, INSIDE_MS, [TEST_PIN]);
      assert.equal(targets.length, 0);
      assert.ok(targets.every((x) => x.endpointId !== newer));
    });

    await t.test("canonical target is lowest active endpoint id when under cap", async () => {
      const { older, newer } = await seedDupEndpoints();
      const targets = await loadActivePinnedPurchaseTargets(db, INSIDE_MS, [TEST_PIN]);
      assert.equal(targets.length, 1);
      const pick = [older, newer].sort().at(0)!;
      assert.equal(targets[0]!.endpointId, pick);
      assert.equal(targets[0]!.settledCount, 0);
    });
  });
}