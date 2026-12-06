// ============================================================
// 長い待ちの経路（2026-12-06・SAFE_PAY C1）を本物の runL1Batch と偽の fetch で回す。ネットには出ない。
// 支払い付きの要求だけ 60 秒の待ちになり、無払いは 20 秒のまま。行の paidTimeoutMs にも 60 秒が残る。
// 毎日のバッチの待ちでは切れる遅い応答が、長い待ちの経路では届く。
//
// Run: TEST_DATABASE_URL=postgres:///vouch_test \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/l1-long-wait.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { L1_LONG_WAIT_PAID_TIMEOUT_MS, L1_REQUEST_TIMEOUT_MS } from "@/lib/observatory/l1-timing";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("l1 long wait (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const TEST_PK = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
  const BASE = "eip155:8453";
  const SLOW_URL = "https://slow-seller.example/api";
  const PAYTO = "0x3333333333333333333333333333333333333333";

  test("L1 long-wait path: paid wait 60 s on the listed endpoint only", async (t) => {
    const { runL1Batch } = await import("@/lib/observatory/l1-runner");
    const { runL1LongWait } = await import("@/lib/observatory/l1-long-wait");
    const { syncCatalog } = await import("@/lib/observatory/catalog-sync");
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { parseCatalogItem } = await import("@/lib/observatory/catalog-source");
    const { BASE_USDC } = await import("@/lib/observatory/x402-payer");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;

    const ENV = [
      "OBSERVATORY_L1_ENABLED",
      "OBSERVATORY_WALLET_PRIVATE_KEY",
      "OBSERVATORY_CELO_L1_ENABLED",
      "OBSERVATORY_ARC_L1_ENABLED",
      "OBSERVATORY_SOLANA_L1_ENABLED",
      "OBSERVATORY_TEMPO_L1_ENABLED",
      "OBSERVATORY_XRPL_L1_ENABLED",
      "OBSERVATORY_STELLAR_L1_ENABLED",
      "OBSERVATORY_L1_CENSUS",
      "L1_SELLER_DAILY_CAP_USD",
      "L1_DOMAIN_DAILY_CAP_USD",
      "L1_LANE_FLOOR_PER_RUN",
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

    const accept = {
      scheme: "exact",
      network: BASE,
      amount: "1000",
      asset: BASE_USDC,
      payTo: PAYTO,
      maxTimeoutSeconds: 120,
      extra: { name: "USD Coin", version: "2" },
    };
    const challenge = () =>
      new Response(JSON.stringify({ x402Version: 2, accepts: [accept] }), { status: 402, headers: { "content-type": "application/json" } });

    async function seed(): Promise<string> {
      await db.execute(
        sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events, x402_payee_watchers, x402_l1_purchases, observed_purchases`,
      );
      const items = [
        parseCatalogItem({
          resource: SLOW_URL,
          accepts: [accept],
          extensions: { bazaar: { info: { input: { method: "GET" } } } },
          quality: { l30DaysTotalCalls: 100, l30DaysUniquePayers: 10 },
        }),
      ];
      await syncCatalog({ fetchResult: { items, totalCount: 1, fetchedCount: 1, complete: true }, today: "2026-12-06" });
      await runL0ProbeBatch({ limit: 10, concurrency: 1, fetchImpl: async () => challenge() });
      const [ep] = await db.select({ id: schema.x402Endpoints.id }).from(schema.x402Endpoints);
      return ep!.id;
    }

    const list = [{ id: "slow-seller", resourceUrl: SLOW_URL, method: "GET", requestedOn: "2026-12-06", source: "seller_retest" as const }];

    await t.test("timers: unpaid 20 s, paid 60 s, and the row records paidTimeoutMs 60000", async () => {
      await seed();
      const armed: number[] = [];
      const orig = globalThis.setTimeout;
      globalThis.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
        if (typeof ms === "number") armed.push(ms);
        return orig(fn as never, ms as never, ...(args as []));
      }) as unknown as typeof globalThis.setTimeout;
      const hits: { paid: boolean; armedMs: number | undefined }[] = [];
      try {
        const out = await runL1LongWait({
          list,
          batchExtras: {
            getPayerUsdcBalance: async () => 1_000_000_000n,
            fetchImpl: async (_url: string, init?: RequestInit) => {
              const headers = new Headers(init?.headers);
              const paid = headers.has("PAYMENT-SIGNATURE") || headers.has("X-PAYMENT");
              hits.push({ paid, armedMs: armed.at(-1) });
              if (!paid) return challenge();
              return new Response(JSON.stringify({ data: "goods" }), { status: 200, headers: { "content-type": "application/json" } });
            },
          },
        });
        assert.equal(out.ran, 1, JSON.stringify(out));
        assert.equal(out.items[0].attempted, 1, JSON.stringify(out));
      } finally {
        globalThis.setTimeout = orig;
      }
      assert.equal(hits.filter((h) => !h.paid)[0]?.armedMs, L1_REQUEST_TIMEOUT_MS, JSON.stringify(hits));
      assert.equal(hits.filter((h) => h.paid)[0]?.armedMs, L1_LONG_WAIT_PAID_TIMEOUT_MS, JSON.stringify(hits));
      const rows = await db.select({ meta: schema.x402L1Purchases.rawResponseMeta }).from(schema.x402L1Purchases);
      assert.equal(rows.length, 1);
      assert.equal((rows[0].meta as { paidTimeoutMs?: number }).paidTimeoutMs, L1_LONG_WAIT_PAID_TIMEOUT_MS);
    });

    // 時間を縮めた同じ形: 無払い 40ms、毎日のバッチの支払い付きも 40ms、長い待ちは 400ms。売り手は支払い付きに 150ms で答える。
    const slowSeller = (aborts: string[]) => async (_url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const paid = headers.has("PAYMENT-SIGNATURE") || headers.has("X-PAYMENT");
      if (!paid) return challenge();
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 150);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          aborts.push("paid");
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        });
      });
      return new Response(JSON.stringify({ data: "slow goods" }), { status: 200, headers: { "content-type": "application/json" } });
    };

    await t.test("a 150 ms seller is cut by the daily wait and delivered by the long wait (scaled)", async () => {
      const id = await seed();
      const dailyAborts: string[] = [];
      await runL1Batch({ onlyEndpointId: id, limit: 1, timeoutMs: 40, getPayerUsdcBalance: async () => 1_000_000_000n, fetchImpl: slowSeller(dailyAborts) });
      assert.deepEqual(dailyAborts, ["paid"], "the daily wait cuts the slow paid answer");

      await seed();
      const longAborts: string[] = [];
      const started = Date.now();
      const out = await runL1LongWait({
        list,
        timeoutMs: 40,
        paidTimeoutMs: 400,
        budgetMs: 30_000, // the slack (23 s) is in every worst case
        batchExtras: { getPayerUsdcBalance: async () => 1_000_000_000n, fetchImpl: slowSeller(longAborts) },
      });
      assert.deepEqual(longAborts, [], "the long wait lets the slow paid answer arrive");
      assert.equal(out.items[0].attempted, 1, JSON.stringify(out));
      assert.ok(Date.now() - started < 5_000, "the run itself is short");
      const rows = await db
        .select({ status: schema.x402L1Purchases.status, http: schema.x402L1Purchases.httpStatusPaid, meta: schema.x402L1Purchases.rawResponseMeta })
        .from(schema.x402L1Purchases);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].http, 200, JSON.stringify(rows));
      assert.equal((rows[0].meta as { paidTimeoutMs?: number }).paidTimeoutMs, 400);
    });
  });
}
