// Circle Gateway stage 1: the catalog read for gateway_pay_plan picks active listings vet402 saw deliver
// (find bar: 80% of judged attempts in 30 days) with an exact accept on a Gateway chain and that chain's USDC.
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("gateway sellers read (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("readGatewaySellers: Gateway-chain USDC exact accepts with delivered purchases, nothing else", async () => {
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const { readGatewaySellers } = await import("@/lib/gateway/sellers");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases RESTART IDENTITY`);

    const PAY_TO = "0x2222222222222222222222222222222222222222";
    async function insertEp(key: string, accepts: unknown, status = "active"): Promise<string> {
      const url = `https://${key}.example/api`;
      const raw = await db.execute(sql`
        INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, status, raw_accepts, last_seen_at)
        VALUES (${`${key}.example/api`}, ${url}, 'cdp_bazaar', 'GET', 'eip155:8453', ${PAY_TO}, '10000', ${status}, ${JSON.stringify(accepts)}::jsonb, now())
        RETURNING id::text AS id`);
      const rows = (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as { id: string }[];
      return rows[0]!.id;
    }
    async function buy(endpointId: string, delivered: number, failed: number, pad: string) {
      await db.execute(sql`
        INSERT INTO x402_l1_purchases (endpoint_id, attempted_at, status, network, http_status_paid, payload_non_empty, tx_hash, spent_units, amount_units)
        SELECT ${endpointId}::uuid, now() - (i || ' hours')::interval,
          CASE WHEN i <= ${delivered} THEN 'settled' ELSE 'settle_failed' END,
          'eip155:8453',
          CASE WHEN i <= ${delivered} THEN 200 ELSE 500 END,
          CASE WHEN i <= ${delivered} THEN true ELSE NULL END,
          '0x' || lpad((i::text || ${pad}), 64, 'a'),
          '1000', '1000'
        FROM generate_series(1, ${delivered + failed}) AS i`);
    }
    const exact = (network: string, asset: string, extra?: unknown) => ({ scheme: "exact", network, amount: "10000", asset, payTo: PAY_TO, ...(extra ? { extra } : {}) });
    const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
    const ARC_USDC = "0x3600000000000000000000000000000000000000";

    const base = await insertEp("base", [exact("eip155:8453", BASE_USDC)]);
    const arc = await insertEp("arc", [exact("eip155:5042", ARC_USDC, { name: "GatewayWalletBatched", version: "1", verifyingContract: "0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE" })]);
    const celo = await insertEp("celo", [exact("eip155:42220", "0xcebA9300f2b948710d2653dD7B07f33A8B32118C")]);
    const wrongAsset = await insertEp("wrongasset", [exact("eip155:8453", "0x0000000000000000000000000000000000000001")]);
    const lowRate = await insertEp("lowrate", [exact("eip155:8453", BASE_USDC)]);
    const delisted = await insertEp("delisted", [exact("eip155:8453", BASE_USDC)], "delisted");
    await insertEp("unbought", [exact("eip155:8453", BASE_USDC)]);

    await buy(base, 5, 0, "b");
    await buy(arc, 3, 0, "c");
    await buy(celo, 5, 0, "d");
    await buy(wrongAsset, 5, 0, "e");
    await buy(lowRate, 3, 7, "f");
    await buy(delisted, 5, 0, "g");

    const rows = await readGatewaySellers(db);
    assert.deepEqual(
      rows.map((r) => [r.url, r.delivered30d, r.paidAttempts30d]),
      [
        ["https://base.example/api", 5, 5],
        ["https://arc.example/api", 3, 3],
      ],
    );
    assert.ok(Array.isArray(rows[0].rawAccepts));
    assert.equal(rows[0].method, "GET");
  });
}
