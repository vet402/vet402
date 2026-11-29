// ============================================================
// L1 の買い直しの枠（refresh lane・2026-11-29・src/lib/observatory/l1-refresh.ts）。
//
// 守ること（お金）:
//  1. 旗が 0（既定・未設定・片方だけ・壊れた値）なら、外への要求の並びも台帳も応答も今と同じ（refresh のキーも無い）。
//  2. 選ぶのは「host の最新の購入行が届いた行で、25 日以上前」の物だけ。届いた日が古い順。25 日未満・届かなかった host は選ばない。
//  3. 1 UTC 日の件数（L1_REFRESH_MAX_PER_DAY）と額（L1_REFRESH_MAX_USD_PER_DAY）を超えない。2 回目のバッチも台帳から数える。
//  4. 402 の額が枠の残りを超えたら署名しない。
//  5. 共有の日次 $25 と停止スイッチの内側（既存の上限は上げない）。支出は共有の日次の台帳に載る。
//
// 場面: 成熟した出品（成立 3 件）は通常の掃引の窓が 30 日なので、届いてから 25〜30 日の host は今の L1 では買われず、
// 30 日目に評判頁の索引の条件から落ちる。この枠はそこだけを拾う。
//
// Run: TEST_DATABASE_URL=postgres://localhost/vet402_refresh_test \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/l1-refresh-lane.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const FUNDED_PAYER = async () => 1_000_000_000n;
const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("l1 refresh lane (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const TEST_PK = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
  const payToFor = (n: number) => `0x${(n + 32).toString(16).padStart(4, "0").repeat(10)}`;

  test("L1 refresh lane", async (t) => {
    const { runL1Batch, publicL1Summary } = await import("@/lib/observatory/l1-runner");
    const { syncCatalog } = await import("@/lib/observatory/catalog-sync");
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { parseCatalogItem } = await import("@/lib/observatory/catalog-source");
    const { BASE_USDC } = await import("@/lib/observatory/x402-payer");
    const { DAILY_BUDGET_USD } = await import("@/lib/observatory/budget");
    const { setSpendingHalt } = await import("@/lib/observatory/kill-switch");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;

    const KEYS = [
      "OBSERVATORY_L1_ENABLED",
      "OBSERVATORY_WALLET_PRIVATE_KEY",
      "L1_REFRESH_MAX_PER_DAY",
      "L1_REFRESH_MAX_USD_PER_DAY",
    ] as const;
    const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
    t.after(async () => {
      for (const k of KEYS) {
        const v = saved[k];
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      await setSpendingHalt({ enabled: false, reason: "test end", updatedBy: "test" });
    });
    process.env.OBSERVATORY_L1_ENABLED = "true";
    process.env.OBSERVATORY_WALLET_PRIVATE_KEY = TEST_PK;
    const setFlags = (perDay: string | undefined, usd: string | undefined) => {
      if (perDay === undefined) delete process.env.L1_REFRESH_MAX_PER_DAY;
      else process.env.L1_REFRESH_MAX_PER_DAY = perDay;
      if (usd === undefined) delete process.env.L1_REFRESH_MAX_USD_PER_DAY;
      else process.env.L1_REFRESH_MAX_USD_PER_DAY = usd;
    };

    type Listing = { key: string; url: string; payTo: string; amount: string; wallAmount?: string; network?: string; probeFails?: boolean };
    const rows = (raw: unknown) => (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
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
                  network: l.network ?? "eip155:8453",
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

    // 1 host 1 出品。登録ドメインも別（売り手ごとの上限に当てない）。
    const listing = (key: string, i: number, amount = "7000"): Listing => ({
      key,
      url: `https://api.refresh-${key}.com/x`,
      payTo: payToFor(i),
      amount,
    });

    async function seed(listings: Listing[]) {
      await db.execute(
        sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events, x402_payee_watchers, x402_l1_purchases, observed_purchases, x402_l1_spend_pool_daily`,
      );
      await syncCatalog({
        fetchResult: {
          items: listings.map((l) =>
            parseCatalogItem({
              resource: l.url,
              accepts: [{ amount: l.amount, asset: BASE_USDC, network: l.network ?? "eip155:8453", payTo: l.payTo }],
              extensions: { bazaar: { info: { input: { method: "GET" } } } },
              quality: { l30DaysTotalCalls: 100, l30DaysUniquePayers: 10 },
            }),
          ),
          totalCount: listings.length,
          fetchedCount: listings.length,
          complete: true,
        },
        today: "2026-11-29",
      });
      // probeFails の出品は L0 の時だけ 404（最新の L0 が pass でない）。
      await runL0ProbeBatch({ limit: 100, concurrency: 8, fetchImpl: wall(listings.filter((l) => !l.probeFails)).fetchImpl });
    }

    /** 過去の行を 1 件足す。既定は delivered（settled・200・本文あり）。 */
    async function history(l: Listing, daysAgo: number, status = "settled") {
      const ep = rows(await db.execute(sql`SELECT id FROM x402_endpoints WHERE resource_url = ${l.url}`))[0];
      assert.ok(ep, `no endpoint ${l.url}`);
      await db.execute(sql`
        INSERT INTO x402_l1_purchases (endpoint_id, status, payer, network, asset, pay_to, amount_units, spent_units, http_status_paid, payload_non_empty, attempted_at)
        VALUES (${ep.id as string}::uuid, ${status}, 'seed', 'eip155:8453', ${BASE_USDC}, ${l.payTo}, '7000', '7000',
                ${status === "settled" ? 200 : 500}, ${status === "settled"}, now() - make_interval(days => ${daysAgo}))`);
    }
    /** 成熟した出品（成立 3 件・通常の掃引の窓は 30 日）。最新の行が latestDaysAgo 日前。 */
    async function matureDelivered(l: Listing, latestDaysAgo: number) {
      await history(l, latestDaysAgo + 2);
      await history(l, latestDaysAgo + 1);
      await history(l, latestDaysAgo);
    }

    const A = listing("a", 1); // 届いてから 29 日
    const B = listing("b", 2); // 27 日
    const C = listing("c", 3); // 26 日
    const D = listing("d", 4); // 20 日（25 日未満）
    const E = listing("e", 5); // 最新の行が settle_failed（28 日前）。それより前は届いていた
    const F = listing("f", 6); // 一度も買っていない（通常の初回購入）
    const ALL = [A, B, C, D, E, F];

    async function seedScenario(listings: Listing[] = ALL) {
      await seed(listings);
      await matureDelivered(A, 29);
      await matureDelivered(B, 27);
      await matureDelivered(C, 26);
      await matureDelivered(D, 20);
      await matureDelivered(E, 35);
      await history(E, 28, "settle_failed");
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
    const refreshUrls = async () => (await todayRows()).filter((r) => r.selection === "refresh" && r.spent > 0n).map((r) => r.url);
    const daySpent = async () => (await todayRows()).reduce((s, r) => s + r.spent, 0n);
    const run = (w: ReturnType<typeof wall>) =>
      runL1Batch({ getPayerUsdcBalance: FUNDED_PAYER, limit: 100, fetchImpl: w.fetchImpl, batchBudgetMs: 120_000 });
    /** 時間の計器を除いた応答（同じ入力で同じになる部分）。 */
    const stable = (s: Awaited<ReturnType<typeof run>>) => {
      const rest: Record<string, unknown> = { ...s };
      for (const k of ["setupMs", "primaryFetchMs", "laneFetchMs"]) delete rest[k];
      return rest;
    };

    await t.test("旗 0: 未設定・片方だけ・壊れた値は、外への要求の並び・台帳・応答が同じ（refresh のキーも無い）", async () => {
      await setSpendingHalt({ enabled: false, reason: "test", updatedBy: "test" });
      const variants: [string | undefined, string | undefined][] = [
        [undefined, undefined],
        ["0", "0"],
        ["0", "1"],
        ["10", "0"],
        ["abc", "1"],
        ["10", "-1"],
        ["", ""],
      ];
      let baseline: { seen: unknown; ledger: unknown; summary: unknown } | null = null;
      for (const [perDay, usd] of variants) {
        setFlags(perDay, usd);
        await seedScenario();
        const w = wall(ALL);
        const s = await run(w);
        assert.equal("refresh" in s, false, `refresh key must be absent for ${perDay}/${usd}`);
        const ledger = (await todayRows()).map((r) => ({ url: r.url, status: r.status, spent: String(r.spent), selection: r.selection }));
        const got = { seen: w.seen, ledger, summary: stable(s) };
        if (baseline === null) {
          baseline = got;
          // 今の L1: 成熟した出品は 30 日の窓なので A〜E は買わない。買うのは未購入の F だけ。
          assert.deepEqual(ledger.map((r) => r.url), [F.url]);
          assert.equal(ledger.some((r) => r.selection !== null), false);
        } else {
          assert.deepEqual(got, baseline, `flags ${perDay}/${usd} changed the batch`);
        }
      }
    });

    await t.test("旗 on: 25 日以上前に届いた host だけを古い順に買う。25 日未満・届かなかった host は選ばない", async () => {
      setFlags("10", "1");
      await seedScenario();
      const w = wall(ALL);
      const s = await run(w);
      assert.deepEqual(await refreshUrls(), [A.url, B.url, C.url], "oldest delivered first; D (<25d) and E (not delivered) left out");
      const today = await todayRows();
      assert.equal(today.some((r) => r.url === D.url), false, "D is not touched");
      assert.equal(today.some((r) => r.url === E.url), false, "E is not touched");
      assert.equal(w.seen.some((c) => c.url === D.url || c.url === E.url), false, "no request to D or E at all");
      assert.ok(today.some((r) => r.url === F.url && r.selection === null), "the ordinary first purchase still runs");
      assert.ok(s.refresh, "refresh summary present when enabled");
      assert.equal(s.refresh!.candidates, 3);
      assert.equal(s.refresh!.paid, 3);
      assert.equal(s.refresh!.spentUnits, "21000");
      assert.equal("refresh" in publicL1Summary(s), false, "not on the public summary");
      // 共有の日次の台帳（日次 $25 を締める day の合計）に、買い直しと通常の購入が同じく載る。
      assert.equal(await daySpent(), 28_000n, "refresh 3 x 7000 + F 7000 on the shared day ledger");

      // 同じ日の 2 回目: 買い直した host は最新の行が今日なので、もう選ばない（二重に払わない）。
      const w2 = wall(ALL);
      const s2 = await run(w2);
      assert.deepEqual(await refreshUrls(), [A.url, B.url, C.url], "no second refresh purchase");
      assert.equal(w2.seen.filter((c) => c.paid).length, 0, "nothing paid on the second run");
      assert.equal(s2.refresh!.usedTodayPaid, 3);
      assert.equal(s2.refresh!.candidates, 0);
    });

    await t.test("Base の掲載でない出品・最新の L0 が pass でない出品は、届いて 25 日以上たっていても選ばない", async () => {
      setFlags("10", "1");
      const G: Listing = { ...listing("g", 7), network: "eip155:137" };
      const H: Listing = { ...listing("h", 8), probeFails: true };
      const listings = [...ALL, G, H];
      await seedScenario(listings);
      await matureDelivered(G, 28);
      await matureDelivered(H, 28);
      const verdicts = rows(
        await db.execute(sql`
          SELECT e.resource_url AS url, e.network,
                 (SELECT verdict FROM x402_l0_probes p WHERE p.endpoint_id = e.id ORDER BY probed_at DESC LIMIT 1) AS verdict
          FROM x402_endpoints e WHERE e.resource_url IN (${G.url}, ${H.url})`),
      );
      const byUrl = new Map(verdicts.map((r) => [String(r.url), r]));
      assert.equal(byUrl.get(G.url)?.network, "eip155:137", "G is listed on a non-Base network");
      assert.equal(byUrl.get(G.url)?.verdict, "pass", "G passes L0, so only the Base filter keeps it out");
      assert.notEqual(byUrl.get(H.url)?.verdict, "pass", "H's latest L0 is not a pass");
      const w = wall(listings);
      await run(w);
      assert.deepEqual(await refreshUrls(), [A.url, B.url, C.url]);
      assert.equal(w.seen.some((c) => c.url === G.url || c.url === H.url), false, "no request to G or H");
    });

    await t.test("件数の上限: 1 日 2 件。2 回目のバッチも台帳から数えて 3 件目を買わない", async () => {
      setFlags("2", "1");
      await seedScenario();
      const s = await run(wall(ALL));
      assert.deepEqual(await refreshUrls(), [A.url, B.url]);
      assert.equal(s.refresh!.paid, 2);
      const w2 = wall(ALL);
      const s2 = await run(w2);
      assert.deepEqual(await refreshUrls(), [A.url, B.url], "the day's count is read from the ledger");
      assert.equal(w2.seen.some((c) => c.url === C.url), false, "C is not even fetched");
      assert.equal(s2.refresh!.usedTodayPaid, 2);
      assert.equal(s2.refresh!.candidates, 0);
    });

    await t.test("額の上限: 1 日 $0.015 なら $0.007 を 2 件まで。3 件目には 402 も取りに行かない", async () => {
      setFlags("10", "0.015");
      await seedScenario();
      const w = wall(ALL);
      const s = await run(w);
      assert.deepEqual(await refreshUrls(), [A.url, B.url]);
      assert.equal(s.refresh!.spentUnits, "14000");
      assert.ok(s.refresh!.capSkipped >= 1);
      assert.equal(w.seen.some((c) => c.url === C.url), false, "C is not fetched");
      const w2 = wall(ALL);
      await run(w2);
      assert.deepEqual(await refreshUrls(), [A.url, B.url], "the day's amount is read from the ledger");
      assert.equal(w2.seen.some((c) => c.url === C.url), false);
    });

    await t.test("402 の額が枠の残りを超えたら署名しない", async () => {
      setFlags("10", "0.01");
      const A2: Listing = { ...A, wallAmount: "15000" };
      const listings = [A2, B, C, D, E, F];
      await seedScenario(listings);
      const w = wall(listings);
      const s = await run(w);
      assert.equal(w.seen.some((c) => c.url === A.url && c.paid), false, "no paid request to A");
      const refreshed = await refreshUrls();
      assert.equal(refreshed.includes(A.url), false);
      assert.ok(BigInt(s.refresh!.spentUnits) <= 10_000n, `refresh spent ${s.refresh!.spentUnits}`);
    });

    await t.test("共有の日次 $25 の内側: 残り $0.01 なら買い直しは 1 件だけ・日の合計は $25 を超えない", async () => {
      setFlags("10", "1");
      await seedScenario();
      const fId = rows(await db.execute(sql`SELECT id FROM x402_endpoints WHERE resource_url = ${F.url}`))[0].id as string;
      const daily = BigInt(DAILY_BUDGET_USD) * 1_000_000n;
      await db.execute(sql`
        INSERT INTO x402_l1_purchases (endpoint_id, status, payer, network, asset, pay_to, amount_units, spent_units, http_status_paid, payload_non_empty, attempted_at)
        VALUES (${fId}::uuid, 'settled', 'seed', 'eip155:8453', ${BASE_USDC}, ${F.payTo}, ${String(daily - 10_000n)}, ${String(daily - 10_000n)}, 200, true, now())`);
      const s = await run(wall(ALL));
      assert.deepEqual(await refreshUrls(), [A.url]);
      assert.ok((await daySpent()) <= daily, `day spent ${await daySpent()}`);
      assert.equal(s.refresh!.paid, 1);
      const refusedRows = (await todayRows()).filter((r) => r.selection === "refresh" && r.spent === 0n);
      assert.equal(refusedRows.length, 0, "refused refresh candidates leave no row (they stay eligible tomorrow)");
    });

    await t.test("停止スイッチ: 立っていれば買い直しも 1 リクエストも出さない", async () => {
      setFlags("10", "1");
      await seedScenario();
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
