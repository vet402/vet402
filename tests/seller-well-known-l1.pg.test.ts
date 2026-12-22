// seller_well_known の出品でも、L1 は支払いの前に実際の 402 を読み、額・宛先・上限を確かめる。
// ソース文字列は見ない。
// Run: env -u DATABASE_URL TEST_DATABASE_URL=postgres://localhost/vet402_manifest_1221 \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/seller-well-known-l1.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const FUNDED_PAYER = async () => 1_000_000_000n;
const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("seller well-known l1 gate (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const TEST_PK = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
  const PAY_TO = "0x76e142933e3ca09d3108bfa02facfec7abd879ff";
  const OTHER_PAY_TO = "0x1111111111111111111111111111111111111111";
  const URL = "https://apix402data.com/api/census";

  test("L1 は seller_well_known でも未払いの 402 を読み、額・宛先・上限が違えば払わない", async (t) => {
    const { runL1Batch } = await import("@/lib/observatory/l1-runner");
    const { syncCatalog } = await import("@/lib/observatory/catalog-sync");
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { parseCatalogItem } = await import("@/lib/observatory/catalog-source");
    const { BASE_USDC, MAX_PER_PURCHASE_UNITS } = await import("@/lib/observatory/x402-payer");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;

    const savedEnabled = process.env.OBSERVATORY_L1_ENABLED;
    const savedKey = process.env.OBSERVATORY_WALLET_PRIVATE_KEY;
    process.env.OBSERVATORY_L1_ENABLED = "true";
    process.env.OBSERVATORY_WALLET_PRIVATE_KEY = TEST_PK;
    t.after(() => {
      if (savedEnabled === undefined) delete process.env.OBSERVATORY_L1_ENABLED;
      else process.env.OBSERVATORY_L1_ENABLED = savedEnabled;
      if (savedKey === undefined) delete process.env.OBSERVATORY_WALLET_PRIVATE_KEY;
      else process.env.OBSERVATORY_WALLET_PRIVATE_KEY = savedKey;
    });

    const seed = async (amount: string) => {
      await db.execute(
        sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events, x402_payee_watchers, x402_l1_purchases, observed_purchases`,
      );
      const item = parseCatalogItem({
        resource: URL,
        accepts: [{ scheme: "exact", amount, asset: BASE_USDC, network: "eip155:8453", payTo: PAY_TO, maxTimeoutSeconds: 300 }],
        extensions: { bazaar: { info: { input: { method: "GET" } } } },
      });
      await syncCatalog({
        fetchResult: { items: [item], totalCount: 1, fetchedCount: 1, complete: true },
        today: "2026-12-21",
        source: "seller_well_known",
      });
      const challenge = (over: { amount?: string; payTo?: string } = {}) =>
        JSON.stringify({
          x402Version: 2,
          accepts: [
            {
              scheme: "exact",
              network: "eip155:8453",
              amount: over.amount ?? amount,
              asset: BASE_USDC,
              payTo: over.payTo ?? PAY_TO,
              maxTimeoutSeconds: 300,
              extra: { name: "USD Coin", version: "2" },
            },
          ],
        });
      await runL0ProbeBatch({
        limit: 5,
        concurrency: 1,
        fetchImpl: async () => new Response(challenge(), { status: 402, headers: { "content-type": "application/json" } }),
      });
      return challenge;
    };

    const paidSeen = (seen: { paid: boolean }[]) => seen.some((s) => s.paid);

    await t.test("未払いが 402 でなければ支払いに進まない", async () => {
      await seed("3000");
      const seen: { url: string; paid: boolean; status: number }[] = [];
      await runL1Batch({
        limit: 5,
        getPayerUsdcBalance: FUNDED_PAYER,
        fetchImpl: async (url, init) => {
          const headers = new Headers(init?.headers);
          const paid = headers.has("PAYMENT-SIGNATURE") || headers.has("X-PAYMENT");
          seen.push({ url, paid, status: 200 });
          return new Response("free", { status: 200 });
        },
      });
      assert.ok(seen.some((s) => s.url === URL && !s.paid), "unpaid request is sent");
      assert.equal(paidSeen(seen), false, "no paid retry");
      const rows = await db.select().from(schema.x402L1Purchases);
      assert.ok(rows.length >= 1);
      assert.ok(rows.every((r) => r.status === "no_402"));
      assert.ok(rows.every((r) => r.spentUnits === "0"));
    });

    await t.test("壁の額が申告と違えば払わない", async () => {
      const challenge = await seed("3000");
      const seen: { paid: boolean }[] = [];
      await runL1Batch({
        limit: 5,
        getPayerUsdcBalance: FUNDED_PAYER,
        fetchImpl: async (_url, init) => {
          const headers = new Headers(init?.headers);
          seen.push({ paid: headers.has("PAYMENT-SIGNATURE") || headers.has("X-PAYMENT") });
          return new Response(challenge({ amount: "9000" }), { status: 402, headers: { "content-type": "application/json" } });
        },
      });
      assert.equal(paidSeen(seen), false);
      const rows = await db.select().from(schema.x402L1Purchases);
      assert.ok(rows.every((r) => r.status === "price_mismatch"));
      assert.ok(rows.every((r) => r.spentUnits === "0"));
    });

    await t.test("壁の宛先が申告と違えば払わない", async () => {
      const challenge = await seed("3000");
      const seen: { paid: boolean }[] = [];
      await runL1Batch({
        limit: 5,
        getPayerUsdcBalance: FUNDED_PAYER,
        fetchImpl: async (_url, init) => {
          const headers = new Headers(init?.headers);
          seen.push({ paid: headers.has("PAYMENT-SIGNATURE") || headers.has("X-PAYMENT") });
          return new Response(challenge({ payTo: OTHER_PAY_TO }), { status: 402, headers: { "content-type": "application/json" } });
        },
      });
      assert.equal(paidSeen(seen), false);
      const rows = await db.select().from(schema.x402L1Purchases);
      assert.ok(rows.every((r) => r.status === "payto_mismatch"));
      assert.ok(rows.every((r) => r.spentUnits === "0"));
    });

    await t.test("1回の上限を超える壁では払わない", async () => {
      const over = String(MAX_PER_PURCHASE_UNITS + 1n);
      const challenge = await seed(over);
      // 実績のない売り手の $0.10 上限で候補から外れると、上限の関所まで届かない。
      // 同じ payTo に配達の実績を足して、未払いの 402 と selectAccept の上限まで進める。
      await db.execute(sql`
        INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset, raw_accepts, status)
        VALUES (
          'apix402data.com/api/history',
          'https://apix402data.com/api/history',
          'seller_well_known',
          'GET',
          'eip155:8453',
          ${PAY_TO},
          '1000',
          ${BASE_USDC},
          ${JSON.stringify([{ scheme: "exact", network: "eip155:8453", amount: "1000", asset: BASE_USDC, payTo: PAY_TO }])}::jsonb,
          'delisted'
        )
      `);
      const hist = (await db.execute(sql`SELECT id FROM x402_endpoints WHERE resource_url = 'https://apix402data.com/api/history'`)) as unknown;
      const histId = ((Array.isArray(hist) ? hist : ((hist as { rows?: { id: string }[] }).rows ?? [])) as { id: string }[])[0]?.id;
      assert.ok(histId);
      for (const daysAgo of [20, 10, 1]) {
        await db.execute(sql`
          INSERT INTO x402_l1_purchases (endpoint_id, status, payer, network, asset, pay_to, amount_units, spent_units, http_status_paid, payload_non_empty, attempted_at)
          VALUES (${histId}::uuid, 'settled', 'seed', 'eip155:8453', ${BASE_USDC}, ${PAY_TO}, '1000', '1000', 200, true, now() - make_interval(days => ${daysAgo}))
        `);
      }
      const seen: { url: string; paid: boolean }[] = [];
      await runL1Batch({
        limit: 5,
        getPayerUsdcBalance: FUNDED_PAYER,
        fetchImpl: async (url, init) => {
          const headers = new Headers(init?.headers);
          seen.push({ url, paid: headers.has("PAYMENT-SIGNATURE") || headers.has("X-PAYMENT") });
          return new Response(challenge({ amount: over }), { status: 402, headers: { "content-type": "application/json" } });
        },
      });
      assert.ok(seen.some((s) => s.url === URL && !s.paid), "unpaid request is sent");
      assert.equal(paidSeen(seen), false, "no paid retry");
      const rows = (await db.select().from(schema.x402L1Purchases)).filter((r) => r.payer !== "seed");
      assert.ok(rows.length >= 1);
      assert.ok(rows.every((r) => r.status === "over_cap"));
      assert.ok(rows.every((r) => r.spentUnits === "0"));
    });
  });
}
