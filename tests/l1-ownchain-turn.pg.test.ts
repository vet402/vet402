// ownchain-turn: 専用回の Postgres 試験（設計の表の主要マス + 同時 2 回の総額）。
// TEST_DATABASE_URL=postgres://localhost/vet402_ownchain_turn_test \
//   npx tsx --test --test-force-exit --test-concurrency=2 tests/l1-ownchain-turn.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const FUNDED = async () => 10_000_000_000n;
const TEST_PK = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const BASE = "eip155:8453";
const ARB = "eip155:42161";

if (!TEST_DB) {
  test("ownchain-turn pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("ownchain-turn dedicated batch", async (t) => {
    const ENV = [
      "OBSERVATORY_L1_ENABLED",
      "OBSERVATORY_WALLET_PRIVATE_KEY",
      "L1_OWN_CHAIN_REBUY",
      "L1_REFRESH_MAX_PER_DAY",
      "L1_REFRESH_MAX_USD_PER_DAY",
    ] as const;
    const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
    t.after(() => {
      for (const k of ENV) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    });
    for (const k of ENV) delete process.env[k];
    process.env.OBSERVATORY_L1_ENABLED = "true";
    process.env.OBSERVATORY_WALLET_PRIVATE_KEY = TEST_PK;
    process.env.L1_REFRESH_MAX_PER_DAY = "55";
    process.env.L1_REFRESH_MAX_USD_PER_DAY = "1";

    const { runL1Batch } = await import("@/lib/observatory/l1-runner");
    const { syncCatalog } = await import("@/lib/observatory/catalog-sync");
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { parseCatalogItem } = await import("@/lib/observatory/catalog-source");
    const { BASE_USDC } = await import("@/lib/observatory/x402-payer");
    const { OWN_CHAIN_SELECTION, OWN_CHAIN_LIFETIME_MAX_UNITS } = await import("@/lib/observatory/l1-own-chain");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");

    type Listing = { url: string; payTo: string; amount: string };

    const rows = (raw: unknown) =>
      (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];

    const pay = (i: number) => `0x${(i + 60).toString(16).padStart(4, "0").repeat(10)}`;
    const url = (k: string) => `https://api.ownchain-turn-${k}.example/x`;

    const wallFor = (map: Map<string, Listing>) => {
      let tx = 0;
      let signed = 0;
      const fetchImpl = async (u: string, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        const sig = headers.get("PAYMENT-SIGNATURE") ?? headers.get("X-PAYMENT");
        const l = map.get(u);
        if (!l) return new Response("nope", { status: 404 });
        if (!sig) {
          return new Response(
            JSON.stringify({
              x402Version: 2,
              accepts: [
                {
                  scheme: "exact",
                  network: BASE,
                  amount: l.amount,
                  asset: BASE_USDC,
                  payTo: l.payTo,
                  maxTimeoutSeconds: 60,
                  extra: { name: "USD Coin", version: "2" },
                },
              ],
            }),
            { status: 402, headers: { "content-type": "application/json" } },
          );
        }
        tx += 1;
        signed += 1;
        return new Response(JSON.stringify({ data: "ok" }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "PAYMENT-RESPONSE": Buffer.from(
              JSON.stringify({
                success: true,
                transaction: `0x${tx.toString(16).padStart(64, "0")}`,
                network: BASE,
                payer: "0x0000000000000000000000000000000000000001",
              }),
            ).toString("base64"),
          },
        });
      };
      return { fetchImpl, signCount: () => signed };
    };

    async function truncate() {
      const db = getDb()!;
      await db.execute(
        sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events, x402_payee_watchers, x402_l1_purchases, observed_purchases, x402_l1_spend_pool_daily`,
      );
    }

    async function seedListings(listings: Listing[]) {
      await syncCatalog({
        fetchResult: {
          items: listings.map((l) =>
            parseCatalogItem({
              resource: l.url,
              accepts: [{ amount: l.amount, asset: BASE_USDC, network: BASE, payTo: l.payTo }],
              extensions: { bazaar: { info: { input: { method: "GET" } } } },
              quality: { l30DaysTotalCalls: 10, l30DaysUniquePayers: 2 },
            }),
          ),
          totalCount: listings.length,
          fetchedCount: listings.length,
          complete: true,
        },
        today: "2026-12-26",
      });
      await runL0ProbeBatch({ limit: 50, concurrency: 4, fetchImpl: wallFor(new Map(listings.map((l) => [l.url, l]))).fetchImpl });
    }

    async function addArbDelivery(listingUrl: string, daysAgo: number) {
      const db = getDb()!;
      const id = rows(await db.execute(sql`SELECT id FROM x402_endpoints WHERE resource_url = ${listingUrl}`))[0]?.id;
      assert.ok(id);
      const payTo = rows(await db.execute(sql`SELECT pay_to FROM x402_endpoints WHERE id = ${id}::uuid`))[0]?.pay_to;
      await db.execute(sql`
        INSERT INTO x402_l1_purchases (endpoint_id, status, payer, network, asset, pay_to, amount_units, spent_units,
          http_status_paid, payload_non_empty, attempted_at)
        VALUES (${String(id)}::uuid, 'settled', 'seed', ${ARB}, ${BASE_USDC}, ${String(payTo)}, '10000', '10000', 200, true,
                now() - make_interval(days => ${daysAgo}))`);
    }

    const runDedicated = (w: ReturnType<typeof wallFor>) =>
      runL1Batch({ onlyOwnChain: true, getPayerUsdcBalance: FUNDED, limit: 50, fetchImpl: w.fetchImpl, batchBudgetMs: 120_000 });

    const runDaily = (w: ReturnType<typeof wallFor>) =>
      runL1Batch({ getPayerUsdcBalance: FUNDED, limit: 50, fetchImpl: w.fetchImpl, batchBudgetMs: 120_000 });

    await t.test("専用回: Arbitrum 届き → Base で own_chain（primaryFetchMs は null）", async () => {
      await truncate();
      const L: Listing = { url: url("dedicated-buy"), payTo: pay(1), amount: "10000" };
      await seedListings([L]);
      await addArbDelivery(L.url, 5);
      const w = wallFor(new Map([[L.url, L]]));
      const s = await runDedicated(w);
      assert.ok(s.ownChain?.paid === 1, JSON.stringify(s.ownChain));
      assert.equal(s.primaryFetchMs, null);
      assert.equal(s.refresh, undefined);
      assert.equal(w.signCount(), 1);
    });

    await t.test("L1_OWN_CHAIN_REBUY=off: 専用回は 0 件・署名なし", async () => {
      process.env.L1_OWN_CHAIN_REBUY = "off";
      try {
        await truncate();
        const L: Listing = { url: url("off"), payTo: pay(2), amount: "10000" };
        await seedListings([L]);
        await addArbDelivery(L.url, 5);
        const w = wallFor(new Map([[L.url, L]]));
        const s = await runDedicated(w);
        assert.equal(s.ownChain, undefined);
        assert.equal(w.signCount(), 0);
      } finally {
        delete process.env.L1_OWN_CHAIN_REBUY;
      }
    });

    await t.test("専用回を 2 本重ねても通算 5_040_000 と掲載 1 回を超えない", async () => {
      await truncate();
      const listings: Listing[] = [];
      for (let i = 0; i < 8; i++) {
        const L = { url: url(`many-${i}`), payTo: pay(10 + i), amount: "10000" };
        listings.push(L);
      }
      await seedListings(listings);
      for (const L of listings) await addArbDelivery(L.url, 6);
      const map = new Map(listings.map((l) => [l.url, l]));
      const w1 = wallFor(map);
      const w2 = wallFor(map);
      await Promise.all([runDedicated(w1), runDedicated(w2)]);
      const db = getDb()!;
      const spent = BigInt(
        String(
          rows(
            await db.execute(sql`
              SELECT coalesce(sum(spent_units::numeric), 0)::text AS s FROM x402_l1_purchases
              WHERE raw_response_meta->>'selection' = ${OWN_CHAIN_SELECTION} AND spent_units::numeric > 0`),
          )[0]?.s ?? "0",
        ).split(".")[0],
      );
      assert.ok(spent <= OWN_CHAIN_LIFETIME_MAX_UNITS, `spent ${spent}`);
      const dup = rows(
        await db.execute(sql`
          SELECT endpoint_id, count(*)::int AS n FROM x402_l1_purchases
          WHERE raw_response_meta->>'selection' = ${OWN_CHAIN_SELECTION} AND spent_units::numeric > 0
          GROUP BY endpoint_id HAVING count(*) > 1`),
      );
      assert.equal(dup.length, 0, JSON.stringify(dup));
    });

    await t.test("候補 0 件の専用回は readFailed を載せない", async () => {
      await truncate();
      const L: Listing = { url: url("zero"), payTo: pay(3), amount: "10000" };
      await seedListings([L]);
      await addArbDelivery(L.url, 31);
      const w = wallFor(new Map([[L.url, L]]));
      const s0 = await runDedicated(w);
      assert.equal(s0.ownChainCandidatesReadFailed, undefined);
      assert.equal(s0.ownChain?.candidates, 0);
    });

    await t.test("普段の回は characterization と同じく own_chain を併用できる", async () => {
      await truncate();
      const L: Listing = { url: url("daily"), payTo: pay(4), amount: "10000" };
      await seedListings([L]);
      await addArbDelivery(L.url, 5);
      const w = wallFor(new Map([[L.url, L]]));
      const s = await runDaily(w);
      assert.ok(s.primaryFetchMs !== null);
    });
  });
}