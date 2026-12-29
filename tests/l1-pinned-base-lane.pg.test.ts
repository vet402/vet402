// ============================================================
// network を書かない予約（Base の出品）は、Arbitrum の枠にも入る出品でも Base で買う。
// ============================================================
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const FUNDED_PAYER = async () => 1_000_000_000n;
const TEST_DB = process.env.TEST_DATABASE_URL;
const PIN_URL = "https://x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev/weather-forecast";
const ARB = { scheme: "exact", network: "eip155:42161", amount: "3000", asset: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", payTo: "0x" + "1".repeat(40), maxTimeoutSeconds: 300, extra: { name: "USD Coin", version: "2" } };
process.env.OBSERVATORY_ARBITRUM_L1_ENABLED = "true";
process.env.ARBITRUM_RPC_URL = "http://127.0.0.1:9";

if (!TEST_DB) {
  test("l1 pinned base lane (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const TEST_PK = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
  const payToFor = (n: string) => `0x${String(n).repeat(40).slice(0, 40)}`;

  after(async () => {
    const { getDb } = await import("@/lib/db/client");
    const db = getDb() as unknown as { $client?: { end?: () => Promise<void> } } | null;
    await db?.$client?.end?.();
  });

  test("L1 pinned purchase of a Base listing that is also in the Arbitrum lane", async (t) => {
    const { runL1Batch } = await import("@/lib/observatory/l1-runner");
    const { syncCatalog } = await import("@/lib/observatory/catalog-sync");
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { parseCatalogItem } = await import("@/lib/observatory/catalog-source");
    const { BASE_USDC } = await import("@/lib/observatory/x402-payer");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const schema = await import("@/lib/db/schema");

    const db = getDb()!;
    const saved = {
      l1: process.env.OBSERVATORY_L1_ENABLED,
      pk: process.env.OBSERVATORY_WALLET_PRIVATE_KEY,
    };
    t.after(() => {
      if (saved.l1 === undefined) delete process.env.OBSERVATORY_L1_ENABLED;
      else process.env.OBSERVATORY_L1_ENABLED = saved.l1;
      if (saved.pk === undefined) delete process.env.OBSERVATORY_WALLET_PRIVATE_KEY;
      else process.env.OBSERVATORY_WALLET_PRIVATE_KEY = saved.pk;
    });
    process.env.OBSERVATORY_L1_ENABLED = "true";
    process.env.OBSERVATORY_WALLET_PRIVATE_KEY = TEST_PK;

    const at = Date.parse("2026-12-29T12:00:00Z");

    let tx = 0;
    const challengeFor = (payTo: string) =>
      JSON.stringify({
        x402Version: 2,
        accepts: [
          {
            scheme: "exact",
            network: "eip155:8453",
            amount: "3000",
            asset: BASE_USDC,
            payTo,
            maxTimeoutSeconds: 300,
            extra: { name: "USD Coin", version: "2" },
          }, { ...ARB, payTo },
        ],
      });

    const settleFetch = async (url: string, init?: RequestInit, payTo?: string) => {
      const headers = new Headers(init?.headers);
      const pt = payTo ?? payToFor(url.includes("weather-forecast") ? "1" : "9");
      if (headers.has("PAYMENT-SIGNATURE") || headers.has("X-PAYMENT")) {
        tx++;
        return new Response(JSON.stringify({ data: "ok" }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "PAYMENT-RESPONSE": Buffer.from(
              JSON.stringify({ success: true, transaction: `0x${String(tx).padStart(64, "0")}`, network: "eip155:8453" }),
            ).toString("base64"),
          },
        });
      }
      return new Response(challengeFor(pt), {
        status: 402,
        headers: { "content-type": "application/json" },
      });
    };

    const seed = async () => {
      await db.execute(
        sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events, x402_payee_watchers, x402_l1_purchases`,
      );
      const items = [
        parseCatalogItem({
          resource: PIN_URL,
          accepts: [{ scheme: "exact", amount: "3000", asset: BASE_USDC, network: "eip155:8453", payTo: payToFor("1"), extra: { name: "USD Coin", version: "2" } }, ARB] as never,
          quality: { l30DaysTotalCalls: 5, l30DaysUniquePayers: 1 },
        }),
        parseCatalogItem({
          resource: "https://seller-high.example/api",
          accepts: [{ amount: "3000", asset: BASE_USDC, network: "eip155:8453", payTo: payToFor("9") }],
          quality: { l30DaysTotalCalls: 5000, l30DaysUniquePayers: 500 },
        }),
      ];
      await syncCatalog({ fetchResult: { items, totalCount: 2, fetchedCount: 2, complete: true }, today: new Date(at).toISOString().slice(0, 10) });
      await runL0ProbeBatch({
        limit: 10,
        fetchImpl: async (url: string) =>
          new Response(challengeFor(payToFor(url.includes("weather-forecast") ? "1" : "9")), {
            status: 402,
            headers: { "content-type": "application/json" },
          }),
      });
    };

    await seed();
    await runL1Batch({ limit: 5, now: () => at, getPayerUsdcBalance: FUNDED_PAYER, fetchImpl: async (url, init) => settleFetch(url, init) });
    const rows = await db.select().from(schema.x402L1Purchases);
    const pinned = rows.filter((r) => (r.rawResponseMeta as Record<string, unknown> | null)?.selection === "pinned_purchase");
    assert.equal(pinned.length, 1);
    assert.equal(pinned[0]!.network, "eip155:8453");
  });
}
