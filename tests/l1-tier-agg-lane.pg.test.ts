// tier_agg 枠の DB 検査（runL1Batch 本番経路）。Run 1 file at a time:
//   TEST_DATABASE_URL=postgres:///vouch_test npx tsx --test --test-force-exit --test-concurrency=1 tests/l1-tier-agg-lane.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { awayFromUtcMidnight } from "./helpers/utc-midnight";

const FUNDED_PAYER = async () => 1_000_000_000n;
const TEST_DB = process.env.TEST_DATABASE_URL;
const TEST_PK = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const CHAIN = "eip155:8453";

if (!TEST_DB) {
  test("l1 tier_agg lane (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("L1 tier_agg lane", async (t) => {
    const { runL1Batch } = await import("@/lib/observatory/l1-runner");
    const { syncCatalog } = await import("@/lib/observatory/catalog-sync");
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { parseCatalogItem } = await import("@/lib/observatory/catalog-source");
    const { BASE_USDC } = await import("@/lib/observatory/x402-payer");
    const { DAILY_BUDGET_USD } = await import("@/lib/observatory/budget");
    const { setSpendingHalt } = await import("@/lib/observatory/kill-switch");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;

    const payToFor = (n: number) => `0x${(n + 32).toString(16).padStart(4, "0").repeat(10)}`;
    const rows = (raw: unknown) => (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];

    type Listing = { key: string; url: string; payTo: string; amount: string; wallAmount?: string };
    const listing = (key: string, i: number, amount = "7000"): Listing => ({
      key,
      url: `https://api.tieragg-${key}.com/x`,
      payTo: payToFor(i),
      amount,
    });

    const ENV_KEYS = [
      "OBSERVATORY_L1_ENABLED",
      "OBSERVATORY_WALLET_PRIVATE_KEY",
      "L1_AGG_SCHEDULER",
      "L1_AGG_DAILY_CAP_USDC",
      "L1_AGG_MAX_PRICE_PER_CALL_USDC",
      "L1_AGG_TARGET_INTERVAL_H",
      "AGG_TIER_TOP_N",
      "L1_REFRESH_MAX_PER_DAY",
      "L1_REFRESH_MAX_USD_PER_DAY",
    ] as const;
    const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    t.after(async () => {
      for (const k of ENV_KEYS) {
        const v = saved[k];
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      await setSpendingHalt({ enabled: false, reason: "test end", updatedBy: "test" });
    });

    process.env.OBSERVATORY_L1_ENABLED = "true";
    process.env.OBSERVATORY_WALLET_PRIVATE_KEY = TEST_PK;
    delete process.env.L1_REFRESH_MAX_PER_DAY;
    delete process.env.L1_REFRESH_MAX_USD_PER_DAY;

    const setTierFlags = (on: boolean, caps?: Partial<Record<string, string>>) => {
      if (!on) {
        delete process.env.L1_AGG_SCHEDULER;
        delete process.env.L1_AGG_DAILY_CAP_USDC;
        delete process.env.L1_AGG_MAX_PRICE_PER_CALL_USDC;
        delete process.env.L1_AGG_TARGET_INTERVAL_H;
        delete process.env.AGG_TIER_TOP_N;
        return;
      }
      process.env.L1_AGG_SCHEDULER = "1";
      process.env.L1_AGG_DAILY_CAP_USDC = caps?.L1_AGG_DAILY_CAP_USDC ?? "1";
      process.env.L1_AGG_MAX_PRICE_PER_CALL_USDC = caps?.L1_AGG_MAX_PRICE_PER_CALL_USDC ?? "0.05";
      process.env.L1_AGG_TARGET_INTERVAL_H = caps?.L1_AGG_TARGET_INTERVAL_H ?? "48";
      process.env.AGG_TIER_TOP_N = caps?.AGG_TIER_TOP_N ?? "25";
      for (const [k, v] of Object.entries(caps ?? {})) {
        if (v !== undefined) process.env[k] = v;
      }
    };

    let txCounter = 0;
    const wall = (listings: Listing[]) => {
      const seen: { url: string; paid: boolean }[] = [];
      const byUrl = new Map(listings.map((l) => [l.url, l]));
      const fetchImpl = async (url: string, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        const paid = headers.has("PAYMENT-SIGNATURE") || headers.has("X-PAYMENT");
        seen.push({ url, paid });
        const l = byUrl.get(url);
        if (!l) return new Response("nope", { status: 404 });
        if (!paid) {
          return new Response(
            JSON.stringify({
              x402Version: 2,
              accepts: [
                {
                  scheme: "exact",
                  network: "eip155:8453",
                  amount: l.wallAmount ?? l.amount,
                  asset: BASE_USDC,
                  payTo: l.payTo,
                  maxTimeoutSeconds: 300,
                  extra: { name: "USD Coin", version: "2" },
                },
              ],
            }),
            { status: 402, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ data: "goods" }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "PAYMENT-RESPONSE": Buffer.from(
              JSON.stringify({
                success: true,
                transaction: `0x${(++txCounter).toString(16).padStart(64, "0")}`,
                network: "eip155:8453",
                payer: "0x0000000000000000000000000000000000000001",
              }),
            ).toString("base64"),
          },
        });
      };
      return { seen, fetchImpl };
    };

    async function seed(listings: Listing[]) {
      await db.execute(
        sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events, x402_payee_watchers, x402_l1_purchases, observed_purchases, x402_l1_spend_pool_daily, settlements, settlement_daily`,
      );
      await syncCatalog({
        fetchResult: {
          items: listings.map((l) =>
            parseCatalogItem({
              resource: l.url,
              accepts: [{ amount: l.amount, asset: BASE_USDC, network: CHAIN, payTo: l.payTo }],
              extensions: { bazaar: { info: { input: { method: "GET" } } } },
              quality: { l30DaysTotalCalls: 100, l30DaysUniquePayers: 10 },
            }),
          ),
          totalCount: listings.length,
          fetchedCount: listings.length,
          complete: true,
        },
        today: "2026-12-03",
      });
      const w = wall(listings);
      await runL0ProbeBatch({ limit: 100, concurrency: 8, fetchImpl: w.fetchImpl });
    }

    async function endpointId(url: string): Promise<string> {
      const ep = rows(await db.execute(sql`SELECT id FROM x402_endpoints WHERE resource_url = ${url}`))[0];
      assert.ok(ep, `no endpoint ${url}`);
      return ep.id as string;
    }

    async function addSettlement(url: string, amount: string, payerSuffix: string) {
      const id = await endpointId(url);
      const tx = `0x${payerSuffix.padEnd(64, "a")}`;
      await db.execute(sql`
        INSERT INTO settlements (chain, tx_hash, purchase_id, asset, amount, payer, payee, payer_id, payee_id,
          observed_at, block_time, attribution, endpoint_id, wash_flag, source)
        VALUES (${CHAIN}, ${tx}, ${CHAIN + ":" + tx}, ${BASE_USDC}, ${amount}, '0xp', '0xq', ${"payer-" + payerSuffix}, 'payee1',
          now(), now(), 'confirmed', ${id}::uuid, 'none', 'chain_index')
      `);
    }

    async function paidHistory(url: string, ago: { days?: number; hours?: number }, selection: string | null = null) {
      const id = await endpointId(url);
      const meta = selection ? JSON.stringify({ selection }) : null;
      const since =
        ago.hours !== undefined
          ? sql`now() - make_interval(hours => ${ago.hours})`
          : sql`now() - make_interval(days => ${ago.days ?? 0})`;
      await db.execute(sql`
        INSERT INTO x402_l1_purchases (endpoint_id, status, payer, network, asset, pay_to, amount_units, spent_units,
          http_status_paid, payload_non_empty, attempted_at, raw_response_meta)
        VALUES (${id}::uuid, 'settled', 'seed', ${CHAIN}, ${BASE_USDC},
          (SELECT pay_to FROM x402_endpoints WHERE id = ${id}::uuid), '7000', '7000', 200, true,
          ${since},
          ${meta ? sql`${meta}::jsonb` : sql`NULL`})
      `);
    }

    const A = listing("a", 1);
    const B = listing("b", 2);
    const C = listing("c", 3);
    const D = listing("d", 4);
    const E = listing("e", 5);
    const F = listing("f", 6, "60000");
    const ORDINARY = listing("z", 99);
    const ALL = [A, B, C, D, E, F, ORDINARY];

    async function seedRanking() {
      await seed(ALL);
      await addSettlement(A.url, "1000000", "aa");
      await addSettlement(B.url, "900000", "bb");
      await addSettlement(C.url, "800000", "cc");
      await addSettlement(D.url, "100000", "dd");
      await addSettlement(E.url, "500000", "ee");
      await addSettlement(F.url, "400000", "ff");
    }

    const todayRows = async () =>
      rows(
        await db.execute(sql`
          SELECT e.resource_url AS url, pu.status, pu.spent_units::text AS spent,
                 CASE WHEN jsonb_typeof(pu.raw_response_meta) = 'object' THEN pu.raw_response_meta->>'selection' END AS selection
          FROM x402_l1_purchases pu JOIN x402_endpoints e ON e.id = pu.endpoint_id
          WHERE pu.attempted_at >= date_trunc('day', now() AT TIME ZONE 'utc') AT TIME ZONE 'utc'
          ORDER BY pu.attempted_at ASC, pu.id ASC`),
      ).map((r) => ({ url: String(r.url), status: String(r.status), spent: BigInt(String(r.spent).split(".")[0]), selection: r.selection ?? null }));

    const tierAggUrls = async () => (await todayRows()).filter((r) => r.selection === "tier_agg" && r.spent > 0n).map((r) => r.url);
    const paidUrlOrder = (seen: { url: string; paid: boolean }[]) => seen.filter((c) => c.paid).map((c) => c.url);
    const daySpent = async () => (await todayRows()).reduce((s, r) => s + r.spent, 0n);

    const run = (w: ReturnType<typeof wall>) =>
      runL1Batch({ getPayerUsdcBalance: FUNDED_PAYER, limit: 100, fetchImpl: w.fetchImpl, batchBudgetMs: 120_000 });

    const stable = (s: Awaited<ReturnType<typeof run>>) => {
      const rest: Record<string, unknown> = { ...s };
      for (const k of ["setupMs", "primaryFetchMs", "laneFetchMs"]) delete rest[k];
      return rest;
    };

    await t.test("旗 OFF・設定 0: summary と有料リクエストの順が旗なし経路と deepEqual", async () => {
      // 種・実行・「今日の行」の読みを同じ UTC 日に置く（2026-12-09 00:00:00Z ちょうどに [] で落ちた）。
      await awayFromUtcMidnight();
      await setSpendingHalt({ enabled: false, reason: "test", updatedBy: "test" });
      const variants: (() => void)[] = [
        () => setTierFlags(false),
        () => {
          setTierFlags(false);
          process.env.L1_AGG_SCHEDULER = "0";
        },
        () => {
          setTierFlags(true);
          process.env.L1_AGG_DAILY_CAP_USDC = "0";
        },
        () => {
          setTierFlags(true);
          process.env.AGG_TIER_TOP_N = "0";
        },
      ];
      let baseline: { summary: unknown; paid: string[] } | null = null;
      let seeded = false;
      for (const apply of variants) {
        apply();
        if (!seeded) {
          await seed(ALL);
          seeded = true;
        } else {
          await db.execute(sql`TRUNCATE x402_l1_purchases, observed_purchases, x402_l1_spend_pool_daily`);
        }
        const w = wall(ALL);
        const s = await run(w);
        assert.equal("tierAgg" in s, false);
        const got = { summary: stable(s), paid: paidUrlOrder(w.seen) };
        if (baseline === null) baseline = got;
        else assert.deepEqual(got, baseline);
      }
    });

    setTierFlags(true, {
      L1_AGG_DAILY_CAP_USDC: "1",
      L1_AGG_MAX_PRICE_PER_CALL_USDC: "0.05",
      L1_AGG_TARGET_INTERVAL_H: "48",
      AGG_TIER_TOP_N: "3",
    });

    await t.test("旗 ON: 決済インデックス上位を古い順に買う（topN の外・周期内・価格超は選ばない）", async () => {
      // 種・実行・「今日の行」の読みを同じ UTC 日に置く（2026-12-09 00:00:00Z ちょうどに [] で落ちた）。
      await awayFromUtcMidnight();
      await seedRanking();
      const w = wall(ALL);
      const s = await run(w);
      assert.ok(s.tierAgg, "tierAgg summary when enabled");
      assert.deepEqual(await tierAggUrls(), [A.url, B.url, C.url], "settlement rank order; D is outside topN=3");
      assert.equal((await todayRows()).some((r) => r.url === D.url && r.selection === "tier_agg"), false);
      assert.equal((await todayRows()).some((r) => r.url === F.url && r.selection === "tier_agg"), false, "tier_agg SQL filters F by catalog price cap");
    });

    await t.test("日次上限: tier_agg の 1 日 $0.014 なら 2 件まで。3 件目は capSkipped", async () => {
      // 種・実行・「今日の行」の読みを同じ UTC 日に置く（2026-12-09 00:00:00Z ちょうどに [] で落ちた）。
      await awayFromUtcMidnight();
      setTierFlags(true, { L1_AGG_DAILY_CAP_USDC: "0.014", AGG_TIER_TOP_N: "10" });
      await seedRanking();
      const w = wall(ALL);
      const s = await run(w);
      assert.deepEqual(await tierAggUrls(), [A.url, B.url]);
      assert.ok(s.tierAgg!.capSkipped >= 1);
      assert.ok(BigInt(s.tierAgg!.spentUnits) <= 14_000n);
    });

    await t.test("周期: 48 時間以内に tier_agg で買っていた host は選ばない", async () => {
      // 種・実行・「今日の行」の読みを同じ UTC 日に置く（2026-12-09 00:00:00Z ちょうどに [] で落ちた）。
      await awayFromUtcMidnight();
      setTierFlags(true, { L1_AGG_TARGET_INTERVAL_H: "48", AGG_TIER_TOP_N: "5" });
      await seedRanking();
      await paidHistory(A.url, { hours: 12 });
      const w = wall(ALL);
      const s = await run(w);
      const bought = await tierAggUrls();
      assert.equal(bought.includes(A.url), false, "last L1 within 48h keeps A out of tier_agg SQL");
      assert.deepEqual(bought, [B.url, C.url, E.url], "settlement rank continues after A");
      assert.equal(s.tierAgg!.candidates, 3);
    });

    await t.test("目録は 1 回の上限以下、402 の額は上限超: 署名も支払いもせず tier_agg_lane_cap", async () => {
      // 種・実行・「今日の行」の読みを同じ UTC 日に置く（2026-12-09 00:00:00Z ちょうどに [] で落ちた）。
      await awayFromUtcMidnight();
      setTierFlags(true, {
        L1_AGG_DAILY_CAP_USDC: "1",
        L1_AGG_MAX_PRICE_PER_CALL_USDC: "0.05",
        AGG_TIER_TOP_N: "5",
      });
      const over: Listing = { key: "over402", url: "https://api.tieragg-over402.com/x", payTo: payToFor(7), amount: "40000", wallAmount: "60000" };
      await seed([over, ORDINARY]);
      await addSettlement(over.url, "9000000", "ov");
      const w = wall([over, ORDINARY]);
      const s = await run(w);
      assert.equal(w.seen.some((c) => c.url === over.url && !c.paid), true, "unpaid 402 is read");
      assert.equal(w.seen.some((c) => c.url === over.url && c.paid), false, "no signed payment request");
      assert.equal((await tierAggUrls()).includes(over.url), false);
      assert.equal((await todayRows()).some((r) => r.url === over.url && r.spent > 0n), false);
      assert.ok(s.tierAgg?.skipReasons.includes("tier_agg_lane_cap"), `skipReasons=${JSON.stringify(s.tierAgg?.skipReasons)} seen=${JSON.stringify(w.seen)} spent=${s.tierAgg?.spentUnits} budgetDenied=${s.budgetDenied}`);
    });

    await t.test("1 回の価格: 402 の額が上限を超えたら署名しない", async () => {
      // 種・実行・「今日の行」の読みを同じ UTC 日に置く（2026-12-09 00:00:00Z ちょうどに [] で落ちた）。
      await awayFromUtcMidnight();
      setTierFlags(true, { L1_AGG_MAX_PRICE_PER_CALL_USDC: "0.01" });
      const F2: Listing = { ...F, wallAmount: "15000" };
      const listings = [A, B, C, D, E, F2, ORDINARY];
      await seed(listings);
      await addSettlement(A.url, "1000000", "a1");
      await addSettlement(F2.url, "2000000", "f1");
      const w = wall(listings);
      const s = await run(w);
      // 2026-12-06（price-at-or-below.ts）: F2 の壁 15000 は目録 60000 より安いので、通常の枠は壁の額で買ってよい
      // （以前は price_mismatch で通常の枠も止まっていた）。tier_agg の枠では署名しないことだけをここで見る。
      const f2Rows = (await todayRows()).filter((r) => r.url === F2.url && r.spent > 0n);
      assert.equal(f2Rows.some((r) => r.selection === "tier_agg"), false, "tier_agg の枠は上限超の 402 に署名しない");
      assert.ok(f2Rows.every((r) => r.spent === 15_000n), `払うのは壁の額だけ: ${JSON.stringify(f2Rows.map((r) => String(r.spent)))}`);
      assert.ok(w.seen.filter((c) => c.url === F2.url && c.paid).length <= f2Rows.length, "記帳の無い支払いの要求は無い");
      assert.equal((await tierAggUrls()).includes(F2.url), false);
      assert.ok(BigInt(s.tierAgg?.spentUnits ?? "0") <= 10_000n);
    });

    await t.test("topN: 指数 4 位以下は tier_agg に入らない", async () => {
      // 種・実行・「今日の行」の読みを同じ UTC 日に置く（2026-12-09 00:00:00Z ちょうどに [] で落ちた）。
      await awayFromUtcMidnight();
      setTierFlags(true, { AGG_TIER_TOP_N: "2" });
      await seedRanking();
      await run(wall(ALL));
      const urls = await tierAggUrls();
      assert.deepEqual(urls, [A.url, B.url]);
      assert.equal(urls.includes(C.url), false);
      assert.equal(urls.includes(D.url), false);
    });

    await t.test("共有の日次 $25 の内側: 残り $0.01 なら tier_agg は 1 件だけ", async () => {
      // 種・実行・「今日の行」の読みを同じ UTC 日に置く（2026-12-09 00:00:00Z ちょうどに [] で落ちた）。
      await awayFromUtcMidnight();
      setTierFlags(true, { L1_AGG_DAILY_CAP_USDC: "1" });
      await seedRanking();
      const zId = await endpointId(ORDINARY.url);
      const daily = BigInt(DAILY_BUDGET_USD) * 1_000_000n;
      await db.execute(sql`
        INSERT INTO x402_l1_purchases (endpoint_id, status, payer, network, asset, pay_to, amount_units, spent_units, http_status_paid, payload_non_empty, attempted_at)
        VALUES (${zId}::uuid, 'settled', 'seed', ${CHAIN}, ${BASE_USDC},
          (SELECT pay_to FROM x402_endpoints WHERE id = ${zId}::uuid), ${String(daily - 10_000n)}, ${String(daily - 10_000n)}, 200, true, now())`);
      const s = await run(wall(ALL));
      assert.deepEqual(await tierAggUrls(), [A.url]);
      assert.ok((await daySpent()) <= daily);
      assert.equal(s.tierAgg!.paid, 1);
    });

    await t.test("停止スイッチ: 立っていれば tier_agg も 1 リクエストも出さない", async () => {
      // 種・実行・「今日の行」の読みを同じ UTC 日に置く（2026-12-09 00:00:00Z ちょうどに [] で落ちた）。
      await awayFromUtcMidnight();
      await seedRanking();
      await setSpendingHalt({ enabled: true, reason: "test halt", updatedBy: "test" });
      try {
        const w = wall(ALL);
        const s = await run(w);
        assert.equal(s.halted, true);
        assert.equal(w.seen.length, 0);
        assert.deepEqual(await todayRows(), []);
      } finally {
        await setSpendingHalt({ enabled: false, reason: "test", updatedBy: "test" });
      }
    });
  });
}