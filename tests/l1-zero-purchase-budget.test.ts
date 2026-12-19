// 予算 0 以下では origin/main と同じく、売り手依頼にも主候補にも入らず即停止する。
// 入力は a12_grok.out の高の再現: batchBudgetMs 0、timeoutMs 30_000、
// 「Base で支払いが成功する」の候補 1 件（402 → 支払い → 200）、売り手依頼 off。
// このリポの試験入口は node:test（tsx --test）。vitest は依存に無い。
// Run: TEST_DATABASE_URL=postgres://$USER@localhost:5432/<自分用> \
//   env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/l1-zero-purchase-budget.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import {
  BUDGET_ZERO_SELLER_RETEST_CATALOG_ENTRY,
  BUDGET_ZERO_SELLER_RETEST_SCENE_NOW_MS,
  budgetZeroSellerRetestPayTo,
  budgetZeroSellerRetestRunOptions,
} from "./helpers/l1-budget-zero-seller-retest-scene";

const TEST_DB = process.env.TEST_DATABASE_URL;
const FIXED_NOW = BUDGET_ZERO_SELLER_RETEST_SCENE_NOW_MS;

if (!TEST_DB) {
  test("l1 zero purchase budget (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("batchBudgetMs 0 and negative budget never call the payment fetch", { timeout: 60_000 }, async () => {
    const { runL1Batch } = await import("@/lib/observatory/l1-runner");
    const { syncCatalog } = await import("@/lib/observatory/catalog-sync");
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { parseCatalogItem } = await import("@/lib/observatory/catalog-source");
    const { BASE_USDC } = await import("@/lib/observatory/x402-payer");
    const { __setDbForTests, getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const postgres = (await import("postgres")).default;
    const { privateKeyToAccount } = await import("viem/accounts");

    const privateKey = `0x${createHash("sha256").update("audit1212-p8-b-characterization").digest("hex")}` as `0x${string}`;
    privateKeyToAccount(privateKey);
    const payToFor = (n: number) => `0x${String(n).repeat(40).slice(0, 40)}`;

    const savedEnv = new Map<string, string | undefined>();
    const touchEnv = (key: string, value: string | undefined) => {
      if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    };
    for (const key of [
      "OBSERVATORY_SOLANA_L1_ENABLED",
      "OBSERVATORY_SOLANA_SECRET_KEY",
      "OBSERVATORY_XRPL_L1_ENABLED",
      "OBSERVATORY_XRPL_SEED",
      "XRPL_RPC_URL",
      "OBSERVATORY_STELLAR_L1_ENABLED",
      "STELLAR_PAYER_SECRET",
      "STELLAR_HORIZON_URL",
      "STELLAR_RPC_URL",
      "OBSERVATORY_HEDERA_L1_ENABLED",
      "OBSERVATORY_ARC_L1_ENABLED",
      "OBSERVATORY_ARC_GATEWAY_L1_ENABLED",
      "ARC_RPC_URL",
      "OBSERVATORY_TEMPO_L1_ENABLED",
      "OBSERVATORY_CELO_L1_ENABLED",
      "OBSERVATORY_BNB_L1_ENABLED",
      "BNB_RPC_URL",
      "OBSERVATORY_ARBITRUM_L1_ENABLED",
      "ARBITRUM_RPC_URL",
      "OBSERVATORY_AVALANCHE_L1_ENABLED",
      "AVALANCHE_RPC_URL",
      "OBSERVATORY_L1_CENSUS",
      "L1_AGG_SCHEDULER",
      "L1_REFRESH_MAX_PER_DAY",
      "L1_REFRESH_MAX_USD_PER_DAY",
      "BLIND_PURCHASES_ENABLED",
      "OBSERVATORY_SELLER_RETEST_TEST_LIST",
      "L1_LANE_FLOOR_PER_RUN",
    ]) {
      touchEnv(key, undefined);
    }
    touchEnv("OBSERVATORY_L1_ENABLED", "true");
    touchEnv("OBSERVATORY_WALLET_PRIVATE_KEY", privateKey);
    touchEnv("OBSERVATORY_SELLER_RETEST_ENABLED", "false");

    const client = postgres(TEST_DB, { max: 1, onnotice: () => {} });
    const db = drizzle(client, { schema });
    __setDbForTests(db);
    const opened = getDb();
    if (!opened) throw new Error("TEST_DATABASE_URL did not open a database");

    const previousFetch = globalThis.fetch;
    globalThis.fetch = async (input) => {
      const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      throw new Error(`outbound fetch refused: ${target}`);
    };

    const baseChallenge = (payTo: string, amount = "3000") =>
      JSON.stringify({
        x402Version: 2,
        accepts: [
          {
            scheme: "exact",
            network: "eip155:8453",
            amount,
            asset: BASE_USDC,
            payTo,
            maxTimeoutSeconds: 300,
            extra: { name: "USD Coin", version: "2" },
          },
        ],
      });
    const isPaid = (init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      return headers.has("PAYMENT-SIGNATURE") || headers.has("X-PAYMENT");
    };
    const receipt = () =>
      new Response('{"data":"goods"}', {
        status: 200,
        headers: {
          "content-type": "application/json",
          "PAYMENT-RESPONSE": Buffer.from(
            JSON.stringify({ success: true, transaction: `0x${"11".repeat(32)}`, network: "eip155:8453" }),
          ).toString("base64"),
        },
      });

    try {
      await opened.execute(sql`
        TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events,
          x402_payee_watchers, x402_l1_purchases, observed_purchases, x402_l1_spend_pool_daily
        RESTART IDENTITY CASCADE
      `);
      const item = parseCatalogItem({
        resource: "https://seller1.example/api",
        accepts: [{ amount: "3000", asset: BASE_USDC, network: "eip155:8453", payTo: payToFor(1) }],
        extensions: { bazaar: { info: { input: { method: "GET" } } } },
        quality: { l30DaysTotalCalls: 900, l30DaysUniquePayers: 90 },
      });
      if (!item) throw new Error("catalog item parse failed");
      await syncCatalog({
        fetchResult: { items: [item], totalCount: 1, fetchedCount: 1, complete: true },
        today: "2026-08-14",
      });
      await runL0ProbeBatch({
        limit: 20,
        concurrency: 1,
        fetchImpl: async () =>
          new Response(baseChallenge(payToFor(1)), { status: 402, headers: { "content-type": "application/json" } }),
      });

      const runBudget = async (batchBudgetMs: number) => {
        const calls: { url: string; paid: boolean }[] = [];
        const summary = await runL1Batch({
          now: () => FIXED_NOW,
          getPayerUsdcBalance: async () => 1_000_000_000n,
          timeoutMs: 30_000,
          limit: 1,
          batchBudgetMs,
          fetchImpl: async (url, init) => {
            calls.push({ url: String(url), paid: isPaid(init) });
            if (!isPaid(init)) {
              return new Response(baseChallenge(payToFor(1)), {
                status: 402,
                headers: { "content-type": "application/json" },
              });
            }
            return receipt();
          },
        });
        return { calls, summary };
      };

      for (const batchBudgetMs of [0, -1]) {
        await opened.execute(sql`TRUNCATE x402_l1_purchases, observed_purchases, x402_l1_spend_pool_daily RESTART IDENTITY CASCADE`);
        const { calls, summary } = await runBudget(batchBudgetMs);
        assert.equal(calls.filter((call) => call.paid).length, 0, `paid fetch at budget ${batchBudgetMs}`);
        assert.equal(calls.length, 0, `any fetch at budget ${batchBudgetMs}`);
        assert.equal(summary.stoppedForDeadline, true, `stoppedForDeadline at budget ${batchBudgetMs}`);
        assert.equal(summary.notAttempted, 1, `notAttempted at budget ${batchBudgetMs}`);
        assert.equal(summary.attempted, 0, `attempted at budget ${batchBudgetMs}`);
      }

      // origin/main の即時 return は売り手依頼レーンより前にある。依頼が残っていても候補数は 0 のまま戻る。
      touchEnv("OBSERVATORY_SELLER_RETEST_ENABLED", "true");
      await opened.execute(sql`
        TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events,
          x402_payee_watchers, x402_l1_purchases, observed_purchases, x402_l1_spend_pool_daily
        RESTART IDENTITY CASCADE
      `);
      const sellerCalls: { paid: boolean }[] = [];
      const sellerPayTo = budgetZeroSellerRetestPayTo(payToFor);
      const sellerRunOpts = budgetZeroSellerRetestRunOptions({
        now: () => FIXED_NOW,
        getPayerUsdcBalance: async () => 1_000_000_000n,
        payTo: sellerPayTo,
        fetchImpl: async (_url, init) => {
          sellerCalls.push({ paid: isPaid(init) });
          return new Response("", { status: 500 });
        },
      });
      assert.deepEqual(sellerRunOpts.sellerRetestCatalog, [
        { ...BUDGET_ZERO_SELLER_RETEST_CATALOG_ENTRY, payTo: sellerPayTo },
      ]);
      assert.equal(sellerRunOpts.batchBudgetMs, 0);
      assert.equal(sellerRunOpts.timeoutMs, 30_000);
      assert.equal(sellerRunOpts.limit, 1);
      const sellerSummary = await runL1Batch(sellerRunOpts);
      assert.equal(sellerCalls.length, 0, "seller retest fetch at budget 0");
      assert.equal(
        sellerSummary.sellerRequestCandidates,
        0,
        "budget 0: purchase deadline fires before the seller-request lane counts candidates",
      );
      assert.deepEqual(sellerSummary.sellerRequestSkips, []);
      assert.equal(sellerSummary.stoppedForDeadline, true);
      assert.equal(sellerSummary.attempted, 0);
    } finally {
      globalThis.fetch = previousFetch;
      __setDbForTests(null);
      await client.end({ timeout: 5 });
      for (const [key, value] of savedEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
}
