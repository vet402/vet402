// ============================================================
// 買う要求と同じ要求で 402 を読む（2026-12-29）: 毎日の並び以外から買う道でも同じ事を、偽の店で 1 本ずつ確かめる。
//   Celo の枠・own_chain・予約（pinned）・優先の測り直し・手の測り直し。
//
// 店は、支払いの resource が呼ばれた URL と同じ時だけ渡す。本物の支払いはしない。
//
// Run: TEST_DATABASE_URL=postgres://localhost/<db> npx tsx --test --test-force-exit --test-concurrency=1 tests/l1-same-request-routes.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("l1 same request routes (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const BASE = "eip155:8453";
  const CELO = "eip155:42220";
  const CELO_USDC = "0xcebA9300f2b948710d2653dD7B07f33A8B32118C";
  const PAYTO = `0x${"a1".repeat(20)}`;
  const PIN_AT = Date.parse("2026-11-27T06:00:00.000Z");

  test("L1 reads the 402 on the request it pays for, on every way to pick a listing", async (t) => {
    const { runL1Batch } = await import("@/lib/observatory/l1-runner");
    const { syncCatalog } = await import("@/lib/observatory/catalog-sync");
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { parseCatalogItem } = await import("@/lib/observatory/catalog-source");
    const { BASE_USDC } = await import("@/lib/observatory/x402-payer");
    const { PINNED_PURCHASES } = await import("@/lib/observatory/pinned-purchases");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;

    const ENV = [
      "OBSERVATORY_L1_ENABLED", "OBSERVATORY_WALLET_PRIVATE_KEY", "OBSERVATORY_L1_DECLARED_QUERY_NETWORKS", "OBSERVATORY_CELO_L1_ENABLED",
      "OBSERVATORY_SELLER_RETEST_ENABLED", "OBSERVATORY_SELLER_RETEST_TEST_LIST", "OBSERVATORY_L1_CENSUS", "L1_OWN_CHAIN_REBUY",
      "L1_REFRESH_MAX_PER_DAY", "L1_REFRESH_MAX_USD_PER_DAY", "BLIND_PURCHASES_ENABLED",
    ] as const;
    const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
    t.after(() => {
      for (const k of ENV) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    });

    const option = (network: string) => ({
      scheme: "exact", network, amount: "1000", asset: network === CELO ? CELO_USDC : BASE_USDC, payTo: PAYTO, maxTimeoutSeconds: 60,
      extra: { name: network === CELO ? "USDC" : "USD Coin", version: "2" },
    });
    const input = { type: "http", method: "GET", queryParams: { symbol: "AAPL" } };
    const rowsOf = (raw: unknown) => (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];

    async function shop(url: string, networks: string[]) {
      for (const k of ENV) delete process.env[k];
      process.env.OBSERVATORY_L1_ENABLED = "true";
      // Hardhat の公開の試験鍵。
      process.env.OBSERVATORY_WALLET_PRIVATE_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
      process.env.OBSERVATORY_L1_DECLARED_QUERY_NETWORKS = `${BASE},${CELO}`;
      await db.execute(sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events, x402_payee_watchers, x402_l1_purchases, observed_purchases, x402_l1_spend_pool_daily, priority_retest_requests`);
      const wall = (asked: string) =>
        new Response(JSON.stringify({ x402Version: 2, accepts: networks.map(option), resource: { url: asked }, extensions: { bazaar: { info: { input } } } }), {
          status: 402,
          headers: { "content-type": "application/json" },
        });
      const item = parseCatalogItem({ resource: url, accepts: networks.map(option), extensions: { bazaar: { info: { input } } }, quality: { l30DaysTotalCalls: 100, l30DaysUniquePayers: 10 } });
      await syncCatalog({ fetchResult: { items: [item], totalCount: 1, fetchedCount: 1, complete: true }, today: "2026-12-29" });
      await runL0ProbeBatch({ limit: 5, concurrency: 1, fetchImpl: async (u: string) => wall(u) });
      const id = String(rowsOf(await db.execute(sql`SELECT id FROM x402_endpoints WHERE resource_url = ${url}`))[0]!.id);
      const seen: { url: string; paid: boolean; network: string | null }[] = [];
      const fetchImpl = async (asked: string, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        const sig = headers.get("PAYMENT-SIGNATURE") ?? headers.get("X-PAYMENT");
        const envelope = sig ? (JSON.parse(Buffer.from(sig, "base64").toString("utf8")) as { resource?: { url?: string }; accepted?: { network?: string } }) : null;
        seen.push({ url: asked, paid: sig !== null, network: envelope?.accepted?.network ?? null });
        if (!envelope) return wall(asked);
        if (envelope.resource?.url !== asked) return new Response(JSON.stringify({ error: "refused" }), { status: 402, headers: { "content-type": "application/json" } });
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "PAYMENT-RESPONSE": Buffer.from(JSON.stringify({ success: true, transaction: `0x${"c".repeat(64)}`, network: envelope.accepted?.network, payer: PAYTO })).toString("base64"),
          },
        });
      };
      /** 無払い 2 本のあと 1 回だけ払い、店が渡した。どの道で選んだかも見る。 */
      const bought = async (network: string, by: { selection?: string; sellerRequestId?: string; priorityRetestId?: string }) => {
        const full = `${url}?symbol=AAPL`;
        assert.deepEqual(seen, [
          { url, paid: false, network: null },
          { url: full, paid: false, network: null },
          { url: full, paid: true, network },
        ]);
        const row = rowsOf(await db.execute(sql`
          SELECT status, network, raw_response_meta->>'termsReadOnPaidRequest' AS reread, raw_response_meta->>'selection' AS selection,
                 raw_response_meta->>'sellerRequestId' AS "sellerRequestId", raw_response_meta->>'priorityRetestId' AS "priorityRetestId"
          FROM x402_l1_purchases WHERE payer IS DISTINCT FROM 'seed'`));
        assert.equal(row.length, 1);
        assert.deepEqual([row[0]!.status, row[0]!.network, row[0]!.reread], ["settle_claimed", network, "true"]);
        for (const [k, v] of Object.entries(by)) assert.equal(row[0]![k], v, k);
      };
      return { id, fetchImpl, bought };
    }
    const FUNDED = async () => 1_000_000_000n;

    await t.test("Celo lane", async () => {
      const s = await shop("https://route-celo.example/v1/q", [CELO]);
      process.env.OBSERVATORY_CELO_L1_ENABLED = "true";
      await runL1Batch({ limit: 5, fetchImpl: s.fetchImpl, getPayerUsdcBalance: FUNDED });
      await s.bought(CELO, {});
    });

    await t.test("own_chain", async () => {
      const s = await shop("https://route-own.example/v1/q", [BASE]);
      process.env.L1_REFRESH_MAX_PER_DAY = "0";
      process.env.L1_REFRESH_MAX_USD_PER_DAY = "0";
      await db.execute(sql`
        INSERT INTO x402_l1_purchases (endpoint_id, status, payer, network, asset, pay_to, amount_units, spent_units, http_status_paid, payload_non_empty, attempted_at)
        VALUES (${s.id}::uuid, 'settled', 'seed', 'eip155:42161', ${BASE_USDC}, ${PAYTO}, '1000', '1000', 200, true, now() - interval '5 days')`);
      await runL1Batch({ limit: 5, fetchImpl: s.fetchImpl, getPayerUsdcBalance: FUNDED });
      await s.bought(BASE, { selection: "own_chain" });
    });

    await t.test("pinned", async () => {
      const pin = PINNED_PURCHASES.find((p) => p.url === "https://x402atlas.xyz/api/chain/block-number" && p.network === CELO);
      assert.ok(pin, "the reservation is in the list");
      const s = await shop(pin.url, [BASE, CELO]);
      process.env.OBSERVATORY_CELO_L1_ENABLED = "true";
      await runL1Batch({ limit: 5, now: () => PIN_AT, fetchImpl: s.fetchImpl, getPayerUsdcBalance: FUNDED });
      await s.bought(CELO, { selection: "pinned_purchase" });
    });

    await t.test("priority re-measure", async () => {
      const { runPriorityRetest, insertPaidPriorityRetest, newPriorityRetestRequest } = await import("@/lib/observatory/priority-retest");
      const url = "https://route-priority.example/v1/q";
      const s = await shop(url, [BASE]);
      const requestId = randomUUID();
      const made = newPriorityRetestRequest({ url, payTo: PAYTO }, new Date(), requestId);
      if (!made.ok) throw new Error(made.error);
      await insertPaidPriorityRetest(db, made.row, {
        network: BASE, payer: `0x${"5".repeat(40)}`, amountAtomic: "5000000", tx: `0x${randomUUID().replace(/-/g, "").padEnd(64, "0")}`, isOwnWallet: false,
      });
      await db.execute(sql`UPDATE priority_retest_requests SET l0_done_at = now(), status = 'l0_done' WHERE id = ${requestId}::uuid`);
      await runPriorityRetest({
        db,
        probe: async () => ({}) as never,
        resolveEndpointId: async () => s.id,
        runBatch: (o: Parameters<typeof runL1Batch>[0]) => runL1Batch({ ...o, fetchImpl: s.fetchImpl, getPayerUsdcBalance: FUNDED }),
      } as never);
      await s.bought(BASE, { priorityRetestId: requestId });
    });

    await t.test("seller re-test by hand", async () => {
      const url = "https://route-retest.example/v1/q";
      const s = await shop(url, [BASE]);
      process.env.OBSERVATORY_SELLER_RETEST_ENABLED = "true";
      await runL1Batch({
        limit: 0, batchBudgetMs: 900_000, fetchImpl: s.fetchImpl, getPayerUsdcBalance: FUNDED,
        sellerRetestCatalog: [{ id: "route-retest", requestedOn: "2026-12-14", sellerDomain: "route-retest.example", url, method: "GET", network: BASE, payTo: PAYTO, expiresOn: "2099-01-14", amountUnits: "1000" }],
      });
      await s.bought(BASE, { sellerRequestId: "route-retest" });
    });
  });
}
