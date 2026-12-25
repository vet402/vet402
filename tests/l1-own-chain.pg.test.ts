// own_chain 枠（2026-12-26・briefs/own-chain-buy.design.md の表）
// Run: TEST_DATABASE_URL=postgres://localhost/vet402_own_chain_test \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/l1-own-chain.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const FUNDED = async () => 10_000_000_000n;
const TEST_PK = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const BASE = "eip155:8453";
const ARB = "eip155:42161";
const CELO = "eip155:42220";
const ARB_USDC = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
const OWN_CHAIN_WALL_MAX = "250000";

if (!TEST_DB) {
  test("l1 own_chain (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("L1 own_chain lane", async (t) => {
    const ENV = [
      "OBSERVATORY_L1_ENABLED",
      "OBSERVATORY_WALLET_PRIVATE_KEY",
      "L1_OWN_CHAIN_REBUY",
      "L1_REFRESH_MAX_PER_DAY",
      "L1_REFRESH_MAX_USD_PER_DAY",
      "OBSERVATORY_ARBITRUM_L1_ENABLED",
      "ARBITRUM_RPC_URL",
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
    process.env.L1_REFRESH_MAX_PER_DAY = "0";
    process.env.L1_REFRESH_MAX_USD_PER_DAY = "0";
    process.env.ARBITRUM_RPC_URL = "http://127.0.0.1:9/arbitrum-own-chain-test";

    const { runL1Batch } = await import("@/lib/observatory/l1-runner");
    const { syncCatalog } = await import("@/lib/observatory/catalog-sync");
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { parseCatalogItem } = await import("@/lib/observatory/catalog-source");
    const { BASE_USDC } = await import("@/lib/observatory/x402-payer");
    const { OWN_CHAIN_SELECTION, OWN_CHAIN_LIFETIME_MAX_UNITS } = await import("@/lib/observatory/l1-own-chain");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;

    type Listing = {
      url: string;
      payTo: string;
      amount: string;
      network?: string;
      wallAmount?: string;
      wallAccepts?: unknown[];
      probeFails?: boolean;
    };

    const rows = (raw: unknown) => (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];

    let tx = 0;
    const wallFor = (map: Map<string, Listing>) => {
      const signed: { url: string; network: string | null }[] = [];
      let unpaidFetchCount = 0;
      const fetchImpl = async (url: string, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        const sig = headers.get("PAYMENT-SIGNATURE") ?? headers.get("X-PAYMENT");
        const decoded = sig
          ? (JSON.parse(Buffer.from(sig, "base64").toString("utf8")) as { accepted?: { network?: string } })
          : null;
        if (sig) signed.push({ url, network: decoded?.accepted?.network ?? null });
        else if (map.has(url)) unpaidFetchCount += 1;
        const l = map.get(url);
        if (!l) return new Response("nope", { status: 404 });
        if (!sig) {
          const accepts =
            l.wallAccepts ??
            (l.wallAmount
              ? [{ scheme: "exact", network: BASE, amount: l.wallAmount, asset: BASE_USDC, payTo: l.payTo, maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" } }]
              : [
                  {
                    scheme: "exact",
                    network: l.network ?? BASE,
                    amount: l.amount,
                    asset: BASE_USDC,
                    payTo: l.payTo,
                    maxTimeoutSeconds: 60,
                    extra: { name: "USD Coin", version: "2" },
                  },
                ]);
          return new Response(JSON.stringify({ x402Version: 2, accepts }), { status: 402, headers: { "content-type": "application/json" } });
        }
        tx += 1;
        return new Response(JSON.stringify({ data: "ok" }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "PAYMENT-RESPONSE": Buffer.from(
              JSON.stringify({
                success: true,
                transaction: `0x${tx.toString(16).padStart(64, "0")}`,
                network: String(decoded?.accepted?.network ?? BASE),
                payer: "0x0000000000000000000000000000000000000001",
              }),
            ).toString("base64"),
          },
        });
      };
      return {
        fetchImpl,
        signed,
        signCount: () => signed.length,
        unpaidFetchCount: () => unpaidFetchCount,
      };
    };

    async function truncate() {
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
              accepts: [{ amount: l.amount, asset: BASE_USDC, network: l.network ?? BASE, payTo: l.payTo }],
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
      const ok = listings.filter((l) => !l.probeFails);
      await runL0ProbeBatch({ limit: 50, concurrency: 4, fetchImpl: wallFor(new Map(ok.map((l) => [l.url, l]))).fetchImpl });
    }

    async function epId(url: string) {
      const r = rows(await db.execute(sql`SELECT id FROM x402_endpoints WHERE resource_url = ${url}`))[0];
      assert.ok(r?.id, url);
      return String(r.id);
    }

    /** カタログ同期に載せない delisted 行だけ足す（complete 同期で本題の掲載が delist されないように）。 */
    async function forceL0Pass(resourceUrl: string) {
      const id = await epId(resourceUrl);
      await db.execute(sql`
        UPDATE x402_l0_probes SET verdict = 'pass', price_consistent = true, fail_reason = NULL
        WHERE endpoint_id = ${id}::uuid`);
    }

    async function seedProvenPayTo(payTo: string) {
      const histUrl = `https://proven-${payTo.slice(2, 10)}.example/hist`;
      await db.execute(sql`
        INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset, raw_accepts, status)
        VALUES (
          ${histUrl},
          ${histUrl},
          'seller_well_known',
          'GET',
          ${BASE},
          ${payTo},
          '1000',
          ${BASE_USDC},
          ${JSON.stringify([{ scheme: "exact", network: BASE, amount: "1000", asset: BASE_USDC, payTo }])}::jsonb,
          'delisted'
        )`);
      const histId = await epId(histUrl);
      for (const daysAgo of [20, 10, 1]) {
        await db.execute(sql`
          INSERT INTO x402_l1_purchases (endpoint_id, status, payer, network, asset, pay_to, amount_units, spent_units,
            http_status_paid, payload_non_empty, attempted_at)
          VALUES (${histId}::uuid, 'settled', 'seed', ${BASE}, ${BASE_USDC}, ${payTo}, '10000', '10000', 200, true,
                  now() - make_interval(days => ${daysAgo}))`);
      }
    }

    async function addPurchase(
      url: string,
      opts: { daysAgo: number; network: string | null; status?: string; selection?: string; blindUntil?: Date },
    ) {
      const id = await epId(url);
      const l = rows(await db.execute(sql`SELECT pay_to FROM x402_endpoints WHERE id = ${id}::uuid`))[0];
      const status = opts.status ?? "settled";
      const meta = opts.selection ? JSON.stringify({ selection: opts.selection }) : null;
      const blindUntil = opts.blindUntil ? opts.blindUntil.toISOString() : null;
      await db.execute(sql`
        INSERT INTO x402_l1_purchases (endpoint_id, status, payer, network, asset, pay_to, amount_units, spent_units,
          http_status_paid, payload_non_empty, attempted_at, blind_until, raw_response_meta)
        VALUES (${id}::uuid, ${status}, 'seed', ${opts.network}, ${BASE_USDC}, ${l.pay_to as string}, '10000', ${status === "settled" ? "10000" : "0"},
                ${status === "settled" ? 200 : 500}, ${status === "settled"}, now() - make_interval(days => ${opts.daysAgo}),
                ${blindUntil}::timestamptz, ${meta}::jsonb)`);
    }

    const pay = (i: number) => `0x${(i + 40).toString(16).padStart(4, "0").repeat(10)}`;
    const url = (k: string) => `https://api.own-chain-${k}.example/x`;

    const run = (w: ReturnType<typeof wallFor>) =>
      runL1Batch({ getPayerUsdcBalance: FUNDED, limit: 50, fetchImpl: w.fetchImpl, batchBudgetMs: 120_000 });

    const ownRows = async () =>
      rows(
        await db.execute(sql`
          SELECT e.resource_url AS url, pu.network, pu.spent_units::text AS spent, pu.status,
                 pu.raw_response_meta->>'selection' AS selection
          FROM x402_l1_purchases pu JOIN x402_endpoints e ON e.id = pu.endpoint_id
          WHERE pu.raw_response_meta->>'selection' = ${OWN_CHAIN_SELECTION}
          ORDER BY pu.attempted_at ASC`),
      );

    await t.test("402 が 0.25 ちょうど・実績あり → 署名 1 回", async () => {
      await truncate();
      const L: Listing = { url: url("wall-cap"), payTo: pay(20), amount: OWN_CHAIN_WALL_MAX, wallAmount: OWN_CHAIN_WALL_MAX };
      await seedListings([L]);
      await seedProvenPayTo(L.payTo);
      await addPurchase(L.url, { daysAgo: 5, network: ARB });
      const w = wallFor(new Map([[L.url, L]]));
      await run(w);
      assert.equal(w.signCount(), 1);
      assert.equal(w.signed[0]?.network, BASE);
    });

    await t.test("Arbitrum で届いた・Base 0 → Base で own_chain", async () => {
      await truncate();
      const L: Listing = { url: url("arb-buy"), payTo: pay(1), amount: "10000" };
      await seedListings([L]);
      await addPurchase(L.url, { daysAgo: 5, network: ARB });
      const w = wallFor(new Map([[L.url, L]]));
      const s = await run(w);
      assert.ok(s.ownChain?.paid === 1, JSON.stringify(s.ownChain));
      assert.equal(w.signCount(), 1);
      const bought = await ownRows();
      assert.ok(bought[0]);
      assert.equal(bought[0].network, BASE);
    });

    await t.test("Base 40 日前に届いた・Celo 5 日前 → 候補", async () => {
      await truncate();
      const L: Listing = { url: url("old-base"), payTo: pay(2), amount: "12000" };
      await seedListings([L]);
      await addPurchase(L.url, { daysAgo: 40, network: BASE });
      await addPurchase(L.url, { daysAgo: 5, network: CELO });
      const w = wallFor(new Map([[L.url, L]]));
      await run(w);
      assert.equal((await ownRows()).length, 1);
    });

    await t.test("Base 3 日前に失敗・Celo 5 日前 → 402 も取りに行かない", async () => {
      await truncate();
      const L: Listing = { url: url("base-fail"), payTo: pay(3), amount: "12000" };
      await seedListings([L]);
      await addPurchase(L.url, { daysAgo: 3, network: BASE, status: "settle_failed" });
      await addPurchase(L.url, { daysAgo: 5, network: CELO });
      const w = wallFor(new Map([[L.url, L]]));
      await run(w);
      assert.equal((await ownRows()).length, 0);
      assert.equal(w.signCount(), 0);
      assert.equal(w.unpaidFetchCount(), 0);
    });

    await t.test("掲載 network base・Base 3 日前に失敗・Celo 5 日前 → 402 も取りに行かない", async () => {
      await truncate();
      const L: Listing = { url: url("base-slug"), payTo: pay(19), amount: "12000", network: "base" };
      await seedListings([L]);
      await addPurchase(L.url, { daysAgo: 3, network: "base", status: "settle_failed" });
      await addPurchase(L.url, { daysAgo: 5, network: CELO });
      const w = wallFor(new Map([[L.url, L]]));
      await run(w);
      assert.equal(w.unpaidFetchCount(), 0);
      assert.equal(w.signCount(), 0);
    });

    await t.test("空 network 2 日前 → 対象外", async () => {
      await truncate();
      const L: Listing = { url: url("empty-net"), payTo: pay(4), amount: "12000" };
      await seedListings([L]);
      await addPurchase(L.url, { daysAgo: 2, network: null, status: "no_eligible_accept" });
      await addPurchase(L.url, { daysAgo: 5, network: CELO });
      const w = wallFor(new Map([[L.url, L]]));
      await run(w);
      assert.equal(w.signCount(), 0);
    });

    await t.test("別チェーンの配達が 31 日前だけ → own_chain 候補外", async () => {
      await truncate();
      const L: Listing = { url: url("stale-other"), payTo: pay(5), amount: "12000" };
      await seedListings([L]);
      await addPurchase(L.url, { daysAgo: 31, network: ARB });
      const w = wallFor(new Map([[L.url, L]]));
      await run(w);
      assert.equal((await ownRows()).length, 0);
    });

    await t.test("別チェーン失敗だけ → 対象外", async () => {
      await truncate();
      const L: Listing = { url: url("fail-only"), payTo: pay(6), amount: "12000" };
      await seedListings([L]);
      await addPurchase(L.url, { daysAgo: 5, network: ARB, status: "settle_failed" });
      const w = wallFor(new Map([[L.url, L]]));
      await run(w);
      assert.equal(w.signCount(), 0);
    });

    await t.test("盲検中の配達 → 対象外", async () => {
      await truncate();
      const L: Listing = { url: url("blind"), payTo: pay(7), amount: "12000" };
      await seedListings([L]);
      await addPurchase(L.url, {
        daysAgo: 5,
        network: ARB,
        blindUntil: new Date(Date.now() + 86_400_000),
      });
      const w = wallFor(new Map([[L.url, L]]));
      await run(w);
      assert.equal(w.signCount(), 0);
    });

    await t.test("Base でない掲載 → 対象外", async () => {
      await truncate();
      const L: Listing = { url: url("injective"), payTo: pay(8), amount: "12000", network: CELO };
      await seedListings([L]);
      await addPurchase(L.url, { daysAgo: 5, network: ARB });
      const w = wallFor(new Map([[L.url, L]]));
      await run(w);
      assert.equal(w.signCount(), 0);
    });

    await t.test("L0 fail → 対象外", async () => {
      await truncate();
      const L: Listing = { url: url("l0fail"), payTo: pay(9), amount: "12000", probeFails: true };
      await seedListings([L]);
      await addPurchase(L.url, { daysAgo: 5, network: ARB });
      const w = wallFor(new Map([[L.url, L]]));
      await run(w);
      assert.equal(w.signCount(), 0);
    });

    await t.test("掲載 0.26 → 対象外", async () => {
      await truncate();
      const L: Listing = { url: url("price-high"), payTo: pay(10), amount: "260000" };
      await seedListings([L]);
      await addPurchase(L.url, { daysAgo: 5, network: ARB });
      const w = wallFor(new Map([[L.url, L]]));
      await run(w);
      assert.equal(w.signCount(), 0);
    });

    await t.test("402 が 0.26・実績あり・売り手実績あり・共通上限 $1 → 署名しない", async () => {
      await truncate();
      const L: Listing = { url: url("wall-high"), payTo: pay(11), amount: "10000", wallAmount: "260000" };
      await seedListings([L]);
      await forceL0Pass(L.url);
      await seedProvenPayTo(L.payTo);
      await addPurchase(L.url, { daysAgo: 5, network: ARB });
      const w = wallFor(new Map([[L.url, L]]));
      await run(w);
      assert.equal(w.signCount(), 0);
      // 402 の額が掲載より高い時は、共通の照合（price_mismatch）が枠の 0.25 の確認より先に止める。枠の確認はその後ろの備え。
      const last = rows(
        await db.execute(sql`SELECT status FROM x402_l1_purchases WHERE endpoint_id = ${await epId(L.url)}::uuid ORDER BY attempted_at DESC LIMIT 1`),
      )[0];
      assert.equal(last.status, "price_mismatch");
    });

    await t.test("Arbitrum 枠 on・402 が Arbitrum だけ → 署名しない", async () => {
      process.env.OBSERVATORY_ARBITRUM_L1_ENABLED = "true";
      await truncate();
      const L: Listing = {
        url: url("arb-only-wall"),
        payTo: pay(12),
        amount: "10000",
        wallAccepts: [
          {
            scheme: "exact",
            network: ARB,
            amount: "10000",
            asset: ARB_USDC,
            payTo: pay(12),
            maxTimeoutSeconds: 60,
            extra: { name: "USD Coin", version: "2" },
          },
        ],
      };
      await seedListings([L]);
      await addPurchase(L.url, { daysAgo: 5, network: CELO });
      const w = wallFor(new Map([[L.url, L]]));
      await runL1Batch({
        getPayerUsdcBalance: async () => 10_000_000_000n,
        limit: 50,
        fetchImpl: w.fetchImpl,
        batchBudgetMs: 120_000,
      });
      assert.equal(w.signCount(), 0);
      delete process.env.OBSERVATORY_ARBITRUM_L1_ENABLED;
    });

    await t.test("Arbitrum 枠 on・402 に Arbitrum と Base → Base で署名 1 回", async () => {
      process.env.OBSERVATORY_ARBITRUM_L1_ENABLED = "true";
      await truncate();
      const pt = pay(21);
      const L: Listing = {
        url: url("arb-base-wall"),
        payTo: pt,
        amount: "10000",
        wallAccepts: [
          {
            scheme: "exact",
            network: ARB,
            amount: "10000",
            asset: ARB_USDC,
            payTo: pt,
            maxTimeoutSeconds: 60,
            extra: { name: "USD Coin", version: "2" },
          },
          {
            scheme: "exact",
            network: BASE,
            amount: "10000",
            asset: BASE_USDC,
            payTo: pt,
            maxTimeoutSeconds: 60,
            extra: { name: "USD Coin", version: "2" },
          },
        ],
      };
      await seedListings([L]);
      await addPurchase(L.url, { daysAgo: 5, network: ARB });
      const w = wallFor(new Map([[L.url, L]]));
      await runL1Batch({
        getPayerUsdcBalance: async () => 10_000_000_000n,
        limit: 50,
        fetchImpl: w.fetchImpl,
        batchBudgetMs: 120_000,
      });
      assert.equal(w.signCount(), 1);
      assert.equal(w.signed[0]?.network, BASE);
      delete process.env.OBSERVATORY_ARBITRUM_L1_ENABLED;
    });

    await t.test("通算残り 0.01・掲載 0.02 は買わない、安い方は買う", async () => {
      await truncate();
      const expensive: Listing = { url: url("dear"), payTo: pay(13), amount: "20000" };
      const cheap: Listing = { url: url("cheap"), payTo: pay(14), amount: "10000" };
      const seedHolder: Listing = { url: url("seed-holder"), payTo: pay(16), amount: "10000" };
      await seedListings([expensive, cheap, seedHolder]);
      await addPurchase(expensive.url, { daysAgo: 6, network: ARB });
      await addPurchase(cheap.url, { daysAgo: 8, network: ARB });
      await addPurchase(seedHolder.url, { daysAgo: 7, network: ARB });
      const spent = OWN_CHAIN_LIFETIME_MAX_UNITS - 10_000n;
      const seedId = await epId(seedHolder.url);
      await db.execute(sql`
        INSERT INTO x402_l1_purchases (endpoint_id, status, payer, network, asset, pay_to, amount_units, spent_units, raw_response_meta, attempted_at)
        SELECT ${seedId}::uuid, 'settled', 'seed', ${BASE}, ${BASE_USDC}, pay_to, '1', ${String(spent)}, '{"selection":"own_chain"}'::jsonb, now()
        FROM x402_endpoints WHERE id = ${seedId}::uuid`);
      const w = wallFor(new Map([[expensive.url, expensive], [cheap.url, cheap], [seedHolder.url, seedHolder]]));
      await run(w);
      const bought = (await ownRows()).map((r) => String(r.url));
      assert.ok(!bought.includes(expensive.url));
      assert.ok(bought.includes(cheap.url));
      assert.equal(w.signCount(), 1);
      const nets = w.signed.map((s) => s.network);
      assert.ok(nets.every((n) => n === BASE || n === "eip155:8453"));
    });

    await t.test("掲載価格が abc でも他の候補は買える", async () => {
      await truncate();
      const bad: Listing = { url: url("bad-price"), payTo: pay(17), amount: "10000" };
      const good: Listing = { url: url("good-price"), payTo: pay(18), amount: "10000" };
      await seedListings([bad, good]);
      await db.execute(sql`UPDATE x402_endpoints SET price_amount = 'abc' WHERE resource_url = ${bad.url}`);
      await addPurchase(good.url, { daysAgo: 5, network: ARB });
      const w = wallFor(new Map([[good.url, good], [bad.url, bad]]));
      const s = await run(w);
      assert.ok(s.ownChain?.paid === 1, JSON.stringify(s.ownChain));
      assert.equal(w.signCount(), 1);
    });

    await t.test("L1_OWN_CHAIN_REBUY=off → 使わない", async () => {
      process.env.L1_OWN_CHAIN_REBUY = "off";
      await truncate();
      const L: Listing = { url: url("off"), payTo: pay(15), amount: "10000" };
      await seedListings([L]);
      await addPurchase(L.url, { daysAgo: 5, network: ARB });
      const w = wallFor(new Map([[L.url, L]]));
      const s = await run(w);
      assert.equal(s.ownChain, undefined);
      assert.equal(w.signCount(), 0);
      delete process.env.L1_OWN_CHAIN_REBUY;
    });
  });
}