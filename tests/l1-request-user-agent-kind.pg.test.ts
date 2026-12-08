// ============================================================
// L1 ランナー: 送った User-Agent の種類を行に残す（2026-12-08・オーナー承認 14:27）。
//
// 守ること:
//  1. 支払い付き要求は変わらない。URL・メソッド・ヘッダーの全部（名前と値）・本文・署名した封筒（accepted・resource・
//     from・to・value）を、この変更より前のランナーと同じ固定の期待値で照らす（「送る要求」の各 subtest）。
//     nonce・validAfter・validBefore・signature は乱数と時刻なので形だけを見る。
//  2. 種類が 3 通り正しく残る: vet402（盲検の旗 off）・blind（Base・標本に当たる）・browser_like（Celo・標本に当たる・
//     盲検の財布は Base だけなので盲検にならない）。生の UA 文字列は行に残さない。
//
// Run: TEST_DATABASE_URL=postgres://localhost/vet402_asent_test \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/l1-request-user-agent-kind.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("l1 request user agent kind (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const TEST_PK = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
  const TEST_ADDR = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266";
  const BLIND_PK = "0x2222222222222222222222222222222222222222222222222222222222222222";
  const BLIND_ADDR = "0x1563915e194d8cfba1943570603f7606a3115508";
  const BASE_CAIP2 = "eip155:8453";
  const CELO_CAIP2 = "eip155:42220";
  const CELO_USDC = "0xcebA9300f2b948710d2653dD7B07f33A8B32118C";
  const VET402_UA = "vet402-observatory-l1/1.0 (+https://vet402.com/observatory/methodology)";
  const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0";

  const GET_URL = "https://getseller.example/api/score";
  const POST_URL = "https://postseller.example/api/run";
  const CELO_URL = "https://celoseller.example/api/balance";
  const GET_PAYTO = "0x3333333333333333333333333333333333333333";
  const POST_PAYTO = "0x4444444444444444444444444444444444444444";
  const CELO_PAYTO = "0x5555555555555555555555555555555555555555";

  test("L1 request user agent kind", async (t) => {
    const { runL1Batch } = await import("@/lib/observatory/l1-runner");
    const { syncCatalog } = await import("@/lib/observatory/catalog-sync");
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { parseCatalogItem } = await import("@/lib/observatory/catalog-source");
    const { BASE_USDC } = await import("@/lib/observatory/x402-payer");
    const { getDb } = await import("@/lib/db/client");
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
      "OBSERVATORY_L1_CENSUS",
      "OBSERVATORY_L1_DECLARED_QUERY_NETWORKS",
      "OBSERVATORY_L1_DECLARED_QUERY_ENABLED",
      "L1_CELO_DAILY_CAP_USD",
      "L1_SELLER_DAILY_CAP_USD",
      "L1_DOMAIN_DAILY_CAP_USD",
      "L1_LANE_FLOOR_PER_RUN",
      "VET402_OPERATOR_PAYTO",
      "BLIND_PURCHASES_ENABLED",
      "HIDDEN_SAMPLE_SHARE",
      "HIDDEN_WALLET_ROTATION_DAYS",
      "OBSERVATORY_BLIND_WALLET_PRIVATE_KEY",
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
    process.env.OBSERVATORY_CELO_L1_ENABLED = "true";
    process.env.OBSERVATORY_L1_DECLARED_QUERY_NETWORKS = `${BASE_CAIP2},${CELO_CAIP2}`;

    const blindOn = (on: boolean) => {
      for (const k of ["BLIND_PURCHASES_ENABLED", "HIDDEN_SAMPLE_SHARE", "HIDDEN_WALLET_ROTATION_DAYS", "OBSERVATORY_BLIND_WALLET_PRIVATE_KEY"]) delete process.env[k];
      if (!on) return;
      process.env.BLIND_PURCHASES_ENABLED = "true";
      process.env.HIDDEN_SAMPLE_SHARE = "1";
      process.env.HIDDEN_WALLET_ROTATION_DAYS = "30";
      process.env.OBSERVATORY_BLIND_WALLET_PRIVATE_KEY = BLIND_PK;
    };

    const baseAccept = (payTo: string, amount: string) => ({
      scheme: "exact", network: BASE_CAIP2, amount, asset: BASE_USDC, payTo, maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" },
    });
    const celoAccept = (payTo: string, amount: string) => ({
      scheme: "exact", network: CELO_CAIP2, amount, asset: CELO_USDC, payTo, maxTimeoutSeconds: 60, extra: { name: "USDC", version: "2" },
    });
    const CATALOG: Record<string, { method: "GET" | "POST"; accepts: unknown[] }> = {
      [GET_URL]: { method: "GET", accepts: [baseAccept(GET_PAYTO, "1000")] },
      [POST_URL]: { method: "POST", accepts: [baseAccept(POST_PAYTO, "2000")] },
      [CELO_URL]: { method: "GET", accepts: [celoAccept(CELO_PAYTO, "1000")] },
    };
    /** 402 の宣言（キーの順番も意味を持つ——送る文字列はこの順）。 */
    const INPUT: Record<string, unknown> = {
      [GET_URL]: { type: "http", method: "GET", queryParams: { token: "0xabc", chain: "base" } },
      [POST_URL]: { type: "http", method: "POST", body: { prompt: "hello world", n: 2 } },
      [CELO_URL]: { type: "http", method: "GET", queryParams: { address: "0xdef" } },
    };
    const wall402 = (url: string) => {
      const key = url.split("?")[0]!;
      const doc = { x402Version: 2, accepts: CATALOG[key]?.accepts ?? [], resource: { url: key }, extensions: { bazaar: { info: { input: INPUT[key] } } } };
      return new Response(JSON.stringify({ error: "payment required" }), {
        status: 402,
        headers: { "content-type": "application/json", "PAYMENT-REQUIRED": Buffer.from(JSON.stringify(doc)).toString("base64") },
      });
    };

    type Paid = { url: string; method: string; headers: Record<string, string>; body: string | null; envelope: Record<string, unknown> };
    let txSeq = 0;
    const wall = () => {
      const paid: Paid[] = [];
      const fetchImpl = async (url: string, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        const sig = headers.get("PAYMENT-SIGNATURE") ?? headers.get("X-PAYMENT");
        if (!sig) return wall402(url);
        const all: Record<string, string> = {};
        headers.forEach((v, k) => {
          all[k] = k === "payment-signature" || k === "x-payment" ? "<payment>" : v;
        });
        const envelope = JSON.parse(Buffer.from(sig, "base64").toString("utf8")) as Record<string, unknown>;
        paid.push({ url, method: String(init?.method), headers: all, body: typeof init?.body === "string" ? init.body : null, envelope });
        txSeq += 1;
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "PAYMENT-RESPONSE": Buffer.from(
              JSON.stringify({ success: true, transaction: `0x${txSeq.toString(16).padStart(64, "b")}`, network: (envelope.accepted as { network?: string })?.network ?? BASE_CAIP2, payer: TEST_ADDR }),
            ).toString("base64"),
          },
        });
      };
      return { paid, fetchImpl };
    };

    async function seed(urls: string[]) {
      await db.execute(
        sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events, x402_payee_watchers, x402_l1_purchases, observed_purchases`,
      );
      const items = urls.map((resource) =>
        parseCatalogItem({
          resource,
          accepts: CATALOG[resource]!.accepts,
          extensions: { bazaar: { info: { input: { method: CATALOG[resource]!.method } } } },
          quality: { l30DaysTotalCalls: 100, l30DaysUniquePayers: 10 },
        }),
      );
      await syncCatalog({ fetchResult: { items, totalCount: items.length, fetchedCount: items.length, complete: true }, today: "2026-12-08" });
      await runL0ProbeBatch({ limit: 10, concurrency: 2, fetchImpl: async (url: string) => wall402(url) });
    }
    const rowFor = async (resourceUrl: string) => {
      const raw = await db.execute(sql`
        SELECT pu.status, pu.network, pu.payer, (pu.blind_until IS NOT NULL) AS blind,
               pu.raw_response_meta->>'requestUserAgentKind' AS kind, pu.raw_response_meta::text AS meta_text
        FROM x402_l1_purchases pu JOIN x402_endpoints e ON e.id = pu.endpoint_id
        WHERE e.resource_url = ${resourceUrl} AND pu.auth_nonce IS NOT NULL`);
      const rows = (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as { status: string; network: string; payer: string; blind: boolean; kind: string | null; meta_text: string }[];
      assert.equal(rows.length, 1, `${resourceUrl}: 署名した行は 1 行`);
      return rows[0]!;
    };
    const FUNDED = async () => 1_000_000_000n;

    /** 封筒の、時刻と乱数に依らない部分。乱数・時刻の欄は形だけ確かめて伏せる。 */
    const signedShape = (e: Record<string, unknown>) => {
      const payload = e.payload as { signature?: string; authorization?: Record<string, string> };
      const a = payload.authorization!;
      assert.match(payload.signature!, /^0x[0-9a-f]{130}$/);
      assert.match(a.nonce!, /^0x[0-9a-f]{64}$/);
      assert.match(a.validAfter!, /^\d+$/);
      assert.match(a.validBefore!, /^\d+$/);
      return { x402Version: e.x402Version, accepted: e.accepted, resource: e.resource, from: a.from!.toLowerCase(), to: a.to!.toLowerCase(), value: a.value };
    };
    const requestOf = (p: Paid) => ({ url: p.url, method: p.method, headers: p.headers, body: p.body });

    // ------------------------------------------------------------ 盲検の旗 off: vet402
    await seed([GET_URL, POST_URL]);
    blindOn(false);
    const off = wall();
    await runL1Batch({ limit: 10, fetchImpl: off.fetchImpl, getPayerUsdcBalance: FUNDED });
    const offGet = off.paid.find((p) => p.url.startsWith(GET_URL))!;
    const offPost = off.paid.find((p) => p.url.startsWith(POST_URL))!;

    await t.test("送る要求（vet402・GET）: URL・ヘッダー・本文・封筒が固定の期待値と同じ", () => {
      assert.deepEqual(requestOf(offGet), {
        url: `${GET_URL}?token=0xabc&chain=base`,
        method: "GET",
        headers: { accept: "application/json", "user-agent": VET402_UA, "payment-signature": "<payment>" },
        body: null,
      });
      assert.deepEqual(signedShape(offGet.envelope), {
        x402Version: 2, accepted: baseAccept(GET_PAYTO, "1000"), resource: { url: GET_URL }, from: TEST_ADDR, to: GET_PAYTO, value: "1000",
      });
    });
    await t.test("送る要求（vet402・POST）: 本文は宣言のまま・content-type 付き", () => {
      assert.deepEqual(requestOf(offPost), {
        url: POST_URL,
        method: "POST",
        headers: { accept: "application/json", "user-agent": VET402_UA, "payment-signature": "<payment>", "content-type": "application/json" },
        body: '{"prompt":"hello world","n":2}',
      });
      assert.deepEqual(signedShape(offPost.envelope), {
        x402Version: 2, accepted: baseAccept(POST_PAYTO, "2000"), resource: { url: POST_URL }, from: TEST_ADDR, to: POST_PAYTO, value: "2000",
      });
    });
    await t.test("行の種類（旗 off）: vet402・生の UA は残さない", async () => {
      for (const url of [GET_URL, POST_URL]) {
        const r = await rowFor(url);
        assert.equal(r.kind, "vet402");
        assert.equal(r.blind, false);
        assert.ok(!r.meta_text.includes("vet402-observatory-l1/"), "生の UA 文字列を残さない");
      }
    });

    // ------------------------------------------------------------ 盲検の旗 on（標本 100%）: Base は blind、Celo は browser_like
    await seed([POST_URL, CELO_URL]);
    blindOn(true);
    const on = wall();
    await runL1Batch({ limit: 10, fetchImpl: on.fetchImpl, getPayerUsdcBalance: FUNDED });
    const onPost = on.paid.find((p) => p.url.startsWith(POST_URL))!;
    const onCelo = on.paid.find((p) => p.url.startsWith(CELO_URL))!;

    await t.test("送る要求（blind・Base POST）: ブラウザ風の UA・盲検の財布で署名", () => {
      assert.deepEqual(requestOf(onPost), {
        url: POST_URL,
        method: "POST",
        headers: { accept: "application/json", "user-agent": BROWSER_UA, "payment-signature": "<payment>", "content-type": "application/json" },
        body: '{"prompt":"hello world","n":2}',
      });
      assert.deepEqual(signedShape(onPost.envelope), {
        x402Version: 2, accepted: baseAccept(POST_PAYTO, "2000"), resource: { url: POST_URL }, from: BLIND_ADDR, to: POST_PAYTO, value: "2000",
      });
    });
    await t.test("送る要求（browser_like・Celo GET）: ブラウザ風の UA・いつもの財布で署名", () => {
      assert.deepEqual(requestOf(onCelo), {
        url: `${CELO_URL}?address=0xdef`,
        method: "GET",
        headers: { accept: "application/json", "user-agent": BROWSER_UA, "payment-signature": "<payment>" },
        body: null,
      });
      assert.deepEqual(signedShape(onCelo.envelope), {
        x402Version: 2, accepted: celoAccept(CELO_PAYTO, "1000"), resource: { url: CELO_URL }, from: TEST_ADDR, to: CELO_PAYTO, value: "1000",
      });
    });
    await t.test("行の種類（旗 on）: Base は blind（盲検の行）、Celo は browser_like（盲検の印なし）・生の UA は残さない", async () => {
      const post = await rowFor(POST_URL);
      assert.equal(post.kind, "blind");
      assert.equal(post.blind, true);
      assert.equal(post.payer, BLIND_ADDR);
      const celo = await rowFor(CELO_URL);
      assert.equal(celo.kind, "browser_like");
      assert.equal(celo.blind, false);
      assert.equal(celo.network, CELO_CAIP2);
      for (const r of [post, celo]) assert.ok(!r.meta_text.includes("Mozilla"), "生の UA 文字列を残さない");
    });
  });
}
