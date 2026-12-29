// 網と取引から vet402 自身の公開の購入を引く読み手（after-pay/deps.ts ownPurchase）。TEST_DATABASE_URL 必須。
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("own purchase (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  const EP = "00000000-0000-4000-8000-0000000012b8";
  const PAYER = `0x${"aB".repeat(20)}`;
  const BASE = "eip155:8453";
  const SOL = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
  const tx = (n: number) => `0x${n.toString(16).padStart(63, "0")}A`;

  after(async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    await getDb()!.execute(sql`TRUNCATE x402_l1_purchases, x402_endpoints RESTART IDENTITY CASCADE`);
  });

  test("公開の行だけを、網と取引の両方で引く。ほかは全部 null", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { ownPurchase, productionAfterPayAnswerDeps } = await import("@/lib/after-pay/deps");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_l1_purchases, x402_endpoints RESTART IDENTITY CASCADE`);
    await db.execute(sql`INSERT INTO x402_endpoints (id, resource_key, resource_url, canonical_url, method, status)
      VALUES (${EP}::uuid, 'own', 'https://own.example/a', 'https://own.example/a', 'GET', 'active')`);
    const add = (hash: string, o: { network?: string; http?: number; until?: string } = {}) =>
      db.execute(sql`INSERT INTO x402_l1_purchases (endpoint_id, status, network, pay_to, asset, amount_units, http_status_paid, payload_non_empty, tx_hash, payer, settlement_verified, attempted_at, blind_until)
        VALUES (${EP}::uuid, 'settled', ${o.network ?? BASE}, ${`0x${"22".repeat(20)}`}, 'usdc', '7000', ${o.http ?? 200}, true, ${hash}, ${PAYER}, true, '2026-11-28T18:01:54Z'::timestamptz, ${o.until ?? null}::timestamptz)`);
    const base58 = "5".repeat(43) + "aB".repeat(22);
    await add(tx(1));
    await add(tx(2), { http: 500 });
    await add(tx(3), { until: "2999-01-01T00:00:00Z" });
    await add(tx(4), { until: "2026-12-01T00:00:00Z" });
    await add(base58, { network: SOL });

    const row = { endpoint_id: EP, payer: PAYER, attempted_at: "2026-11-28T18:01:54Z", delivered: true, method: "GET", url: "https://own.example/a" };
    const got = (hash: string, network = BASE) => ownPurchase({ network, tx: hash });
    assert.deepEqual(await got(tx(1)), row);
    assert.deepEqual(await got(tx(1).toLowerCase()), row);
    assert.deepEqual(await got(tx(2)), { ...row, delivered: false });
    assert.equal(await got(tx(3)), null);
    assert.deepEqual(await got(tx(4)), row);
    assert.equal(await got(tx(1), "eip155:42220"), null);
    assert.equal(await got(tx(9)), null);
    assert.deepEqual(await got(base58, SOL), row);
    assert.equal(await got(base58.toLowerCase(), SOL), null);
    // 3 つの口（after-pay・/tx・MCP）が使う読み手に入っている。
    assert.equal(productionAfterPayAnswerDeps()!.ownPurchase, ownPurchase);
  });
}
