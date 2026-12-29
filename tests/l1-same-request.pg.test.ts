// ============================================================
// L1 ランナー: 買う要求と同じ要求で 402 を読む（2026-12-29）。
//
// 守ること:
//  1. 払う要求の URL・本文・見出しが最初の無払いの要求と違えば、払う要求そのものを支払いの見出しなしで 1 回送り、返った 402 に払う。
//     同じなら送らない。1 回の購入の無払いの要求は最大 2 本。
//  2. 読み直した 402 は、値段・宛先・資産・網の照合と、1 件の上限・予算・予約をもう一度全部通る。通らなければ署名しない。
//  店も決済も全部この中の偽物（外へは 1 本も出ない）。
//
// Run: TEST_DATABASE_URL=postgres://localhost/<db> npx tsx --test --test-force-exit --test-concurrency=1 tests/l1-same-request.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("l1 same request (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const URL_ = "https://shop.example/api";
  const PAY_A = `0x${"a1".repeat(20)}`;
  const PAY_B = `0x${"b2".repeat(20)}`;
  const ARBITRUM = "eip155:42161";
  const ARBITRUM_USDC = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
  const QUERY = { symbol: "AAPL" };
  const BODY = { text: "hello" };

  type Req = { url: string; method: string; body: string | null; headers: Record<string, string>; paid: boolean; envelope: Envelope | null; crossOriginBody: string | null; httpsOnly: boolean };
  type Envelope = { resource?: { url?: string }; accepted?: { amount?: string; payTo?: string; extra?: { quoteId?: string } }; payload?: { authorization?: { to?: string; value?: string } } };
  type Terms = { amount?: string; payTo?: string; resourceUrl?: string; quoteId?: string; status?: number; baseOnly?: boolean };

  test("L1 reads the 402 on the request it pays for", async (t) => {
    const { runL1Batch } = await import("@/lib/observatory/l1-runner");
    const { syncCatalog } = await import("@/lib/observatory/catalog-sync");
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { parseCatalogItem } = await import("@/lib/observatory/catalog-source");
    const { BASE_USDC } = await import("@/lib/observatory/x402-payer");
    const { DAILY_BUDGET_USD } = await import("@/lib/observatory/budget");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;

    const ENV = ["OBSERVATORY_L1_ENABLED", "OBSERVATORY_WALLET_PRIVATE_KEY", "OBSERVATORY_L1_DECLARED_QUERY_NETWORKS", "OBSERVATORY_ARBITRUM_L1_ENABLED", "ARBITRUM_RPC_URL"] as const;
    const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
    const setEnv = () => {
      process.env.OBSERVATORY_L1_ENABLED = "true";
      // Hardhat の公開の試験鍵。
      process.env.OBSERVATORY_WALLET_PRIVATE_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
      process.env.OBSERVATORY_L1_DECLARED_QUERY_NETWORKS = `eip155:8453,${ARBITRUM}`;
      process.env.OBSERVATORY_ARBITRUM_L1_ENABLED = "true";
      process.env.ARBITRUM_RPC_URL = "http://127.0.0.1:9/test-rpc";
    };
    t.after(() => {
      for (const k of ENV) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    });

    type Shop = {
      method: "GET" | "POST";
      /** Base が先頭で、Arbitrum の宛先を 2 つ宣言した出品。 */
      lane?: boolean;
      /** 無払いの要求への答え（n は何本目の無払いか）。 */
      terms: (req: Req, n: number) => Terms;
      /** 支払い付きの要求を受けるか。最後に返した 402 の条件つき。 */
      accepts: (req: Req, last: Terms) => boolean;
      spentToday?: string;
      noDeclaration?: boolean;
      /** 宣言の本文（既定は BODY）。 */
      body?: Record<string, unknown>;
      /** 支払い付きの要求を断る時の error の語。 */
      refusal?: string;
    };

    async function run(shop: Shop, options: { slowFirstMs?: number; timeoutMs?: number } = {}) {
      setEnv();
      const network = shop.lane ? ARBITRUM : "eip155:8453";
      const option = (net: string, x: Terms) => ({
        scheme: "exact", network: net, amount: x.amount ?? "3000", asset: net === ARBITRUM ? ARBITRUM_USDC : BASE_USDC, payTo: x.payTo ?? PAY_A, maxTimeoutSeconds: 300,
        extra: { name: "USD Coin", version: "2", ...(x.quoteId ? { quoteId: x.quoteId } : {}) },
      });
      const input = { type: "http", method: shop.method, ...(shop.noDeclaration ? {} : shop.method === "GET" ? { queryParams: QUERY } : { body: shop.body ?? BODY }) };
      const wall = (x: Terms) =>
        x.status !== undefined
          ? new Response("{}", { status: x.status, headers: { "content-type": "application/json" } })
          : new Response(
              JSON.stringify({
                x402Version: 2,
                accepts: shop.lane ? [option("eip155:8453", {}), ...(x.baseOnly ? [] : [option(ARBITRUM, x)])] : [option(network, x)],
                resource: { url: x.resourceUrl ?? URL_ },
                extensions: { bazaar: { info: { input } } },
              }),
              { status: 402, headers: { "content-type": "application/json" } },
            );
      await db.execute(sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events, x402_payee_watchers, x402_l1_purchases, observed_purchases`);
      const item = parseCatalogItem({
        resource: URL_,
        accepts: shop.lane ? [option("eip155:8453", {}), option(ARBITRUM, {}), option(ARBITRUM, { payTo: PAY_B })] : [option(network, {})],
        extensions: { bazaar: { info: { input } } },
        quality: { l30DaysTotalCalls: 100, l30DaysUniquePayers: 10 },
      });
      await syncCatalog({ fetchResult: { items: [item], totalCount: 1, fetchedCount: 1, complete: true }, today: new Date().toISOString().slice(0, 10) });
      await runL0ProbeBatch({ limit: 5, concurrency: 1, fetchImpl: async () => wall({}) });
      // 別の出品が今日もう使った額（台帳の行）。
      if (shop.spentToday) {
        await db.execute(sql`INSERT INTO x402_l1_purchases (endpoint_id, attempted_at, status, network, pay_to, amount_units, spent_units, payer)
          VALUES (gen_random_uuid(), now(), 'settled', 'eip155:8453', ${`0x${"d4".repeat(20)}`}, ${shop.spentToday}, ${shop.spentToday}, 'earlier')`);
      }

      const seen: Req[] = [];
      let last: Terms = {};
      let unpaidN = 0;
      const fetchImpl = async (url: string, init?: RequestInit, call?: { crossOriginBody?: string; httpsOnly?: boolean }) => {
        const headers = Object.fromEntries(new Headers(init?.headers).entries());
        const sig = headers["payment-signature"] ?? headers["x-payment"];
        const envelope = sig ? (JSON.parse(Buffer.from(sig, "base64").toString("utf8")) as Envelope) : null;
        const req: Req = { url, method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : null, headers, paid: sig !== undefined, envelope, crossOriginBody: call?.crossOriginBody ?? null, httpsOnly: call?.httpsOnly === true };
        seen.push(req);
        if (!sig) {
          unpaidN += 1;
          if (unpaidN === 1 && options.slowFirstMs) await new Promise((r) => setTimeout(r, options.slowFirstMs));
          if (unpaidN === 2 && options.slowFirstMs) {
            await new Promise((_, reject) => init!.signal!.addEventListener("abort", () => reject(new Error("aborted by the runner"))));
          }
          last = shop.terms(req, unpaidN);
          return wall(last);
        }
        if (!shop.accepts(req, last)) return new Response(JSON.stringify({ error: shop.refusal ?? "refused" }), { status: 402, headers: { "content-type": "application/json" } });
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "PAYMENT-RESPONSE": Buffer.from(JSON.stringify({ success: true, transaction: `0x${"c".repeat(64)}`, network, payer: PAY_A })).toString("base64"),
          },
        });
      };
      const startedAt = Date.now();
      const summary = await runL1Batch({ limit: 5, fetchImpl, getPayerUsdcBalance: async () => 1_000_000_000n, ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}) });
      const raw = await db.execute(sql`
        SELECT status, network, amount_units, spent_units, pay_to, auth_nonce, http_status_paid,
               raw_response_meta->>'reason' AS reason, raw_response_meta->>'phase' AS phase, (raw_response_meta->>'termsReadOnPaidRequest')::boolean AS reread
        FROM x402_l1_purchases WHERE payer IS DISTINCT FROM 'earlier'`);
      const rows = (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as {
        status: string; network: string | null; amount_units: string | null; spent_units: string; pay_to: string | null; auth_nonce: string | null; http_status_paid: number | null; reason: string | null; phase: string | null; reread: boolean | null;
      }[];
      return { seen, unpaid: seen.filter((r) => !r.paid), paid: seen.filter((r) => r.paid), rows, summary, elapsedMs: Date.now() - startedAt };
    }
    type Run = Awaited<ReturnType<typeof run>>;

    const FULL_URL = `${URL_}?symbol=AAPL`;
    const bought = (r: Run, amount = "3000") => {
      assert.equal(r.paid.length, 1);
      assert.equal(r.rows.length, 1);
      assert.equal(r.rows[0].status, "settle_claimed");
      assert.equal(r.rows[0].amount_units, amount);
      assert.equal(r.rows[0].spent_units, amount);
      assert.equal(r.paid[0].envelope?.payload?.authorization?.value, amount);
      assert.equal(r.rows[0].reread, true);
    };
    const notSigned = (r: Run) => {
      assert.equal(r.paid.length, 0);
      assert.ok(r.rows.every((x) => x.spent_units === "0" && x.auth_nonce === null), JSON.stringify(r.rows));
    };
    /** 2 本目の無払いの要求は、支払いの見出しを除いて支払い付きの要求と同じ。 */
    const sameRequest = (r: Run) => {
      assert.equal(r.unpaid.length, 2);
      const strip = (q: Req) => {
        const headers = { ...q.headers };
        delete headers["payment-signature"];
        delete headers["x-payment"];
        return { url: q.url, method: q.method, body: q.body, headers, crossOriginBody: q.crossOriginBody };
      };
      assert.deepEqual(strip(r.unpaid[1]), strip(r.paid[0]));
      assert.equal(r.unpaid[1].httpsOnly && r.paid[0].httpsOnly, true);
      assert.notDeepEqual(strip(r.unpaid[0]), strip(r.paid[0]));
    };

    await t.test("1型 query で resource が変わる: 買え、resource は払う要求の 402 のもの", async () => {
      const r = await run({ method: "GET", terms: (q) => ({ resourceUrl: q.url }), accepts: (q) => q.envelope?.resource?.url === q.url });
      bought(r);
      sameRequest(r);
      assert.deepEqual(r.seen.map((q) => q.url), [URL_, FULL_URL, FULL_URL]);
      assert.equal(r.paid[0].envelope?.resource?.url, FULL_URL);
    });

    await t.test("2型 query が無いと 400: 支払い付きが 400 の店は買え、無払いが 400 の店は 1 本で止まり署名 0", async () => {
      const r = await run({ method: "GET", terms: () => ({}), accepts: (q) => new URL(q.url).searchParams.has("symbol") });
      bought(r);
      sameRequest(r);
      const r2 = await run({ method: "GET", terms: (q) => (new URL(q.url).searchParams.has("symbol") ? {} : { status: 400 }), accepts: () => true });
      notSigned(r2);
      assert.equal(r2.unpaid.length, 1);
      assert.equal(r2.rows[0].status, "no_402");
    });

    await t.test("3型 本文で額が変わる: 目録以下なら新しい額で買い、目録より高ければ署名 0", async () => {
      const shop = (amount: string): Shop => ({ method: "POST", terms: (q) => ({ amount: q.body === JSON.stringify(BODY) ? amount : "3000" }), accepts: (q) => q.envelope?.payload?.authorization?.value === amount });
      const r = await run(shop("2000"));
      bought(r, "2000");
      sameRequest(r);
      assert.equal(r.unpaid[0].body, "{}");
      assert.equal(r.unpaid[1].body, JSON.stringify(BODY));
      assert.equal(r.unpaid[1].crossOriginBody, "refuse");
      const up = await run(shop("5000"));
      notSigned(up);
      assert.equal(up.unpaid.length, 2);
      assert.equal(up.rows[0].status, "price_mismatch");
    });

    await t.test("4型 毎回違う quote: 最後に受け取った quote で払う", async () => {
      const r = await run({ method: "GET", terms: (_q, n) => ({ quoteId: `q${n}` }), accepts: (q, last) => q.envelope?.accepted?.extra?.quoteId === last.quoteId });
      bought(r);
      assert.equal(r.paid[0].envelope?.accepted?.extra?.quoteId, "q2");
    });

    await t.test("5型 2 回目に受取先が変わる: 目録に無い宛先も、目録に在る別の宛先も署名 0", async () => {
      const r = await run({ method: "GET", terms: (_q, n) => ({ payTo: n === 1 ? PAY_A : PAY_B }), accepts: () => true });
      notSigned(r);
      assert.equal(r.unpaid.length, 2);
      assert.equal(r.rows[0].status, "payto_mismatch");
      // Base が先頭の出品を Arbitrum で買う。目録は Arbitrum の宛先を 2 つ宣言していて、どちらも照合は通る。
      const lane = { method: "GET" as const, lane: true, accepts: () => true };
      const steady = await run({ ...lane, terms: () => ({}) });
      bought(steady);
      assert.equal(steady.rows[0].network, ARBITRUM);
      const swapped = await run({ ...lane, terms: (_q, n) => ({ payTo: n === 1 ? PAY_A : PAY_B }) });
      notSigned(swapped);
      assert.deepEqual([swapped.rows[0].status, swapped.rows[0].reason], ["request_error", "paid_request_terms_changed"]);
      // 2 回目に網が変わる（Arbitrum の選択肢が消え、Base だけになる）。
      const moved = await run({ ...lane, terms: (_q, n) => (n === 1 ? {} : { baseOnly: true }) });
      notSigned(moved);
      assert.deepEqual([moved.rows[0].status, moved.rows[0].reason], ["request_error", "paid_request_terms_changed"]);
    });

    await t.test("1 件の上限を超える額に変わった 402: 署名 0・予算の行が残らない", async () => {
      const r = await run({ method: "GET", terms: (_q, n) => ({ amount: n === 1 ? "3000" : "900000" }), accepts: () => true });
      notSigned(r);
      assert.equal(r.unpaid.length, 2);
      assert.equal(r.summary.spentUnitsTotal, "0");
      assert.equal(r.rows[0].status, "price_mismatch");
    });

    await t.test("今日の残りを超える額に変わった 402: 新しい額で予算を見て署名 0・予算の行が残らない", async () => {
      const spentToday = String(DAILY_BUDGET_USD * 1_000_000 - 1000);
      const shop = (second: string): Shop => ({ method: "GET", spentToday, terms: (_q, n) => ({ amount: n === 1 ? "100" : second }), accepts: () => true });
      const fits = await run(shop("900"));
      bought(fits, "900");
      const over = await run(shop("3000"));
      notSigned(over);
      assert.equal(over.unpaid.length, 2);
      assert.equal(over.summary.spentUnitsTotal, "0");
      assert.equal(over.rows[0]?.status, "budget_denied");
    });

    await t.test("2 本目が 402 でない: 署名 0・売り手の失敗の status を書かない", async () => {
      const r = await run({ method: "GET", terms: (_q, n) => (n === 1 ? {} : { status: 500 }), accepts: () => true });
      notSigned(r);
      assert.deepEqual([r.rows[0].status, r.rows[0].phase, r.rows[0].reason], ["request_error", "unpaid_same_request", "paid_request_no_402"]);
    });

    await t.test("2 本目が 402 でない行: vet402 の失敗率も売り手の失敗も増やさず、冷却には数える。答えの無い行は失敗率に入る", async () => {
      const { fetchSloSnapshot } = await import("@/lib/scoring/l0-accuracy");
      const { readAllBaseRows } = await import("@/lib/sellers/reader");
      const { classifySellerRow } = await import("@/lib/sellers/fix-modes");
      const errors = async () => (await fetchSloSnapshot()).l1_7d!;
      await run({ method: "GET", terms: (_q, n) => (n === 1 ? {} : { status: 503 }), accepts: () => true });
      assert.deepEqual([(await errors()).attempts, (await errors()).request_errors], [1, 0]);
      const [row] = await readAllBaseRows(db);
      const c = classifySellerRow(row);
      assert.deepEqual([c.mode?.side, c.confirmedSeller], ["vet402", false]);
      const id = String(row.endpointId);
      const again = async () => {
        let asked = 0;
        await runL1Batch({ limit: 5, fetchImpl: async () => ((asked += 1), new Response("{}", { status: 503 })), getPayerUsdcBalance: async () => 1_000_000_000n });
        return asked;
      };
      // 同じ行が 3 日続いた出品は、店へ 1 本も送らない。
      await db.execute(sql`UPDATE x402_l1_purchases SET attempted_at = now() - interval '2 days' WHERE endpoint_id = ${id}::uuid`);
      for (const days of [3, 4]) {
        await db.execute(sql`INSERT INTO x402_l1_purchases (endpoint_id, attempted_at, status, spent_units, raw_response_meta)
          SELECT endpoint_id, now() - make_interval(days => ${days}), status, '0', raw_response_meta FROM x402_l1_purchases WHERE endpoint_id = ${id}::uuid LIMIT 1`);
      }
      assert.equal(await again(), 0);
      // 2 回だけなら、間隔の窓（20 日前へずらす）を過ぎれば買いに行く。3 回なら同じ日付でも行かない。
      await db.execute(sql`UPDATE x402_l1_purchases SET attempted_at = attempted_at - interval '20 days'`);
      assert.equal(await again(), 0);
      await db.execute(sql`DELETE FROM x402_l1_purchases WHERE attempted_at = (SELECT min(attempted_at) FROM x402_l1_purchases)`);
      assert.ok((await again()) > 0);
      await db.execute(sql`DELETE FROM x402_l1_purchases`);
      for (const days of [2, 3, 4]) {
        await db.execute(sql`INSERT INTO x402_l1_purchases (endpoint_id, attempted_at, status, spent_units, raw_response_meta)
          VALUES (${id}::uuid, now() - make_interval(days => ${days}), 'request_error', '0', '{"phase":"unpaid_same_request","reason":"paid_request_no_402"}'::jsonb)`);
      }
      assert.equal((await errors()).request_errors, 0);
      // 条件が変わった行も同じ。通信が切れた行と、ほかの phase の request_error は今までどおり数える。
      const setMeta = (meta: Record<string, string>) => db.execute(sql`UPDATE x402_l1_purchases SET raw_response_meta = ${JSON.stringify(meta)}::jsonb`);
      await setMeta({ phase: "unpaid_same_request", reason: "paid_request_terms_changed" });
      assert.equal((await errors()).request_errors, 0);
      await setMeta({ phase: "unpaid_same_request", reason: "paid_request_unpaid_error" });
      assert.equal((await errors()).request_errors, 3);
      await setMeta({ phase: "unpaid", reason: "paid_request_no_402" });
      assert.equal((await errors()).request_errors, 3);
      await db.execute(sql`UPDATE x402_l1_purchases SET raw_response_meta = NULL`);
      assert.equal((await errors()).request_errors, 3);
      await db.execute(sql`UPDATE x402_l1_purchases SET status = 'in_flight'`);
      assert.equal((await errors()).request_errors, 3);
      // 公開する率（10 行から出る）も同じ数え方。
      await db.execute(sql`INSERT INTO x402_l1_purchases (endpoint_id, attempted_at, status, spent_units)
        SELECT ${id}::uuid, now() - interval '1 day', 'settled', '0' FROM generate_series(1, 9)`);
      assert.equal((await fetchSloSnapshot()).l1_probe_error_rate_pct, 25);
      await db.execute(sql`UPDATE x402_l1_purchases SET status = 'request_error', raw_response_meta = '{"phase":"unpaid_same_request","reason":"paid_request_no_402"}'::jsonb WHERE status = 'in_flight'`);
      assert.equal((await fetchSloSnapshot()).l1_probe_error_rate_pct, 0);
    });

    await t.test("2 本の無払いの要求の待ちは合計で timeoutMs", async () => {
      const r = await run({ method: "GET", terms: () => ({}), accepts: () => true }, { slowFirstMs: 1200, timeoutMs: 2000 });
      notSigned(r);
      assert.equal(r.rows[0].reason, "paid_request_unpaid_error");
      assert.ok(r.elapsedMs < 3000, `${r.elapsedMs}ms`);
    });

    await t.test("同じ要求で 402 を読んでも支払いが断られた行: 公開の文は、宣言を運ばなかったのは最初の無払いの要求だけと書く", async () => {
      const { readAllBaseRows } = await import("@/lib/sellers/reader");
      const { classifySellerRow } = await import("@/lib/sellers/fix-modes");
      const { readSellerBoard, readSellerDetail } = await import("@/lib/sellers/reader");
      const { resolveSellerPage } = await import("@/lib/sellers/board");
      const { sellerHostText } = await import("@/lib/sellers/host-text");
      for (const method of ["GET", "POST"] as const) {
        const r = await run({ method, terms: () => ({}), accepts: () => false });
        sameRequest(r);
        await db.execute(sql`UPDATE x402_l1_purchases SET attempted_at = attempted_at - interval '3 days'`);
        const mode = classifySellerRow((await readAllBaseRows(db))[0]).mode;
        assert.equal(mode?.key, "refused_changed_request");
        const data = await resolveSellerPage("shop.example", {
          board: () => readSellerBoard(db),
          detail: (host: string) => readSellerDetail(db, host),
          purchasedHosts: async () => [],
          otherChains: async () => null,
        });
        assert.ok(data.kind !== "none");
        const text = sellerHostText("shop.example", data);
        assert.match(text, /and the first unpaid request did not\./);
        assert.doesNotMatch(`${mode?.title} ${mode?.what} ${text}`, /(?:the|its) unpaid (?:one|request)\b/);
      }
    });

    await t.test("この日より後の行は、店が resource_mismatch と答えても resourceFromOtherRequestSql の印が付かない", async () => {
      const { resourceFromOtherRequestSql } = await import("@/lib/sellers/payment-shape-classification");
      const marked = async () => {
        const raw = await db.execute(sql.raw(`SELECT id FROM x402_l1_purchases WHERE ${resourceFromOtherRequestSql()}`));
        return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])).length;
      };
      // 宣言の本文が最初の要求と同じ `{}`（読み直さない）と、違う本文（読み直す）の両方。
      for (const [body, unpaid] of [[{}, 1], [BODY, 2]] as const) {
        const r = await run({ method: "POST", body, refusal: "resource_mismatch", terms: () => ({}), accepts: () => false });
        assert.equal(r.unpaid.length, unpaid);
        assert.deepEqual([r.rows[0].status, r.rows[0].http_status_paid, r.rows[0].reread], ["settle_failed", 402, true]);
        assert.equal(await marked(), 0);
      }
    });

    await t.test("要求が変わらない購入は、無払い 1 本のまま", async () => {
      const r = await run({ method: "GET", noDeclaration: true, terms: () => ({}), accepts: () => true });
      assert.equal(r.paid.length, 1);
      assert.equal(r.unpaid.length, 1);
      assert.equal(r.rows[0].status, "settle_claimed");
      assert.equal(r.rows[0].reread, null);
    });
  });
}
