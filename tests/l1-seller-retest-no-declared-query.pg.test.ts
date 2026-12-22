// ============================================================
// 売り手依頼の sendDeclaredQuery: false（2026-12-22・cartcheck の 400 の直し）。
//
// 12/22 12:01Z、cartcheck-2026-12-14-cases は本番の許可リスト（OBSERVATORY_L1_DECLARED_QUERY_NETWORKS に Base）で
// 有料の要求に宣言の例のクエリ（/v1/cases?unit=1998&…）が付き、封筒の resource.url（/v1/cases・クエリ無し）と
// 食い違って 400 "Payment must match this URL and quote." を受けた（お金は動いていない）。
//
// 守ること（模擬の売り手は cartcheck と同じく、呼ばれた URL と封筒の resource.url が違えば決済せず 400）:
//  1. 欄が false の依頼: 許可リストに Base があっても、呼ぶ URL ＝ 依頼の URL ＝ 封筒の resource.url。
//     行の requestQuery は "refused"、requestQuerySha256 は無い。額・宛先・チェーン・封筒は欄の無い依頼と同じ。
//  2. 欄の無い依頼: 今と全く同じ（宣言のクエリを足した URL・requestQuery "declared"・ハッシュ・封筒の形）。
//  3. 新しい id は 1 回だけ選ばれ、前の id（本物の nonce の行がある）は完了扱いのまま選ばれない。
//
// Run: TEST_DATABASE_URL=postgres://localhost/vet402_x400_test \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/l1-seller-retest-no-declared-query.pg.test.ts
// ============================================================
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import type * as L1Runner from "@/lib/observatory/l1-runner";
import type * as SellerRetest from "@/lib/observatory/seller-retest";
import type * as SellerRetestRequests from "@/lib/observatory/seller-retest-requests";
import type * as Drizzle from "drizzle-orm";

const TEST_DB = process.env.TEST_DATABASE_URL;
const INDEX_SQL_FILE = path.join(__dirname, "..", "scripts", "sql", "2026-10-30-seller-retest-request-id-unique.sql");

if (!TEST_DB) {
  test("l1 seller retest no declared query (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const TEST_PK = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
  const FUNDED = async () => 1_000_000_000n;
  const URL_BARE = "https://cartcheck-mock.example/v1/cases";
  const PAY_TO = "0xdA89C4b801F86d21522225DFA7988a7E7Ac1d403";
  const AMOUNT = "80000";
  /** 本番の cartcheck の 402 と同じ宣言（2026-12-22 実測）。どれも default 付きの任意項目。 */
  const DECLARED = { unit: 1998, tier: 3, bps: 1250, fee: 599, free: 5245, other: 0 };
  const DECLARED_QUERY = "unit=1998&tier=3&bps=1250&fee=599&free=5245&other=0";

  type Db = NonNullable<ReturnType<typeof import("@/lib/db/client").getDb>>;
  let db!: Db;
  let sql!: typeof Drizzle.sql;
  let l1!: typeof L1Runner;
  let sr!: typeof SellerRetest;
  let BASE_CAIP2 = "";
  let BASE_USDC = "";

  const KEYS = [
    "OBSERVATORY_L1_ENABLED",
    "OBSERVATORY_WALLET_PRIVATE_KEY",
    "OBSERVATORY_SELLER_RETEST_ENABLED",
    "OBSERVATORY_SELLER_RETEST_TEST_LIST",
    "OBSERVATORY_L1_DECLARED_QUERY_NETWORKS",
    "OBSERVATORY_L1_CENSUS",
  ] as const;
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

  const rowsOf = (raw: unknown): Record<string, unknown>[] =>
    (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];

  const req = (id: string, extra: Partial<SellerRetestRequests.SellerRetestRequest> = {}): SellerRetestRequests.SellerRetestRequest => ({
    id,
    requestedOn: "2026-12-14",
    sellerDomain: "cartcheck-mock.example",
    url: URL_BARE,
    method: "GET",
    network: BASE_CAIP2,
    payTo: PAY_TO,
    expiresOn: "2099-01-14",
    amountUnits: AMOUNT,
    ...extra,
  });

  type Seen = { url: string; paid: boolean; envelope: Record<string, unknown> | null };
  /** cartcheck と同じ: 有料の要求は、呼ばれた URL と封筒の resource.url が違えば決済せず 400。 */
  const wall = (paidBody: string = JSON.stringify({ cases: [] })) => {
    const seen: Seen[] = [];
    const fetchImpl = async (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const sig = headers.get("PAYMENT-SIGNATURE") ?? headers.get("X-PAYMENT");
      const envelope = sig ? (JSON.parse(Buffer.from(sig, "base64").toString("utf8")) as Record<string, unknown>) : null;
      seen.push({ url, paid: sig !== null, envelope });
      if (!sig) {
        const doc = {
          x402Version: 2,
          accepts: [
            {
              scheme: "exact",
              network: BASE_CAIP2,
              amount: AMOUNT,
              asset: BASE_USDC,
              payTo: PAY_TO,
              maxTimeoutSeconds: 120,
              extra: { name: "USD Coin", version: "2" },
            },
          ],
          resource: { url: URL_BARE },
          extensions: { bazaar: { info: { input: { type: "http", method: "GET", queryParams: DECLARED } } } },
        };
        return new Response(JSON.stringify({ error: "payment required" }), {
          status: 402,
          headers: { "content-type": "application/json", "PAYMENT-REQUIRED": Buffer.from(JSON.stringify(doc)).toString("base64") },
        });
      }
      const resourceUrl = (envelope as { resource?: { url?: string } } | null)?.resource?.url;
      if (resourceUrl !== url) {
        return new Response(JSON.stringify({ error: "Payment must match this URL and quote." }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(paidBody, {
        status: 200,
        headers: {
          "content-type": "application/json",
          "PAYMENT-RESPONSE": Buffer.from(
            JSON.stringify({
              success: true,
              transaction: `0x${createHash("sha256").update(url + seen.length).digest("hex")}`,
              network: BASE_CAIP2,
              payer: "0x0000000000000000000000000000000000000001",
            }),
          ).toString("base64"),
        },
      });
    };
    return { seen, fetchImpl };
  };

  const run = (catalog: readonly SellerRetestRequests.SellerRetestRequest[], fetchImpl: (u: string, i?: RequestInit) => Promise<Response>) =>
    l1.runL1Batch({ getPayerUsdcBalance: FUNDED, fetchImpl, limit: 0, batchBudgetMs: 900_000, timeoutMs: 5_000, sellerRetestCatalog: catalog });

  const rowsFor = async (id: string) =>
    rowsOf(
      await db.execute(sql`
        SELECT pu.status, pu.http_status_paid, pu.amount_units, pu.pay_to, pu.network, pu.auth_nonce,
               pu.raw_response_meta->>'requestQuery' AS request_query,
               pu.raw_response_meta->>'requestQuerySha256' AS request_query_sha256,
               pu.raw_response_meta ? 'requestQuery' AS has_key,
               pu.raw_response_meta ? 'requestQuerySha256' AS has_sha_key
        FROM x402_l1_purchases pu
        WHERE pu.raw_response_meta->>'sellerRequestId' = ${id}
          AND pu.auth_nonce IS NOT NULL
        ORDER BY pu.attempted_at`),
    );

  /** 封筒のうち時刻・乱数に依らない部分（何に署名したか）。 */
  const signedShape = (s: Seen) => {
    const e = s.envelope as {
      x402Version?: unknown;
      accepted?: unknown;
      resource?: unknown;
      payload?: { authorization?: { from?: string; to?: string; value?: string } };
    };
    return {
      x402Version: e.x402Version,
      accepted: e.accepted,
      resource: e.resource,
      from: e.payload?.authorization?.from,
      to: e.payload?.authorization?.to,
      value: e.payload?.authorization?.value,
      keys: Object.keys(e).sort(),
    };
  };

  before(async () => {
    l1 = await import("@/lib/observatory/l1-runner");
    sr = await import("@/lib/observatory/seller-retest");
    ({ sql } = await import("drizzle-orm"));
    const payer = await import("@/lib/observatory/x402-payer");
    BASE_CAIP2 = payer.BASE_CAIP2;
    BASE_USDC = payer.BASE_USDC;
    const { getDb } = await import("@/lib/db/client");
    db = getDb()!;
    await db.execute(sql.raw(readFileSync(INDEX_SQL_FILE, "utf8")));
  });

  after(() => {
    for (const k of KEYS) {
      const v = saved[k];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  beforeEach(async () => {
    process.env.OBSERVATORY_L1_ENABLED = "true";
    process.env.OBSERVATORY_WALLET_PRIVATE_KEY = TEST_PK;
    process.env.OBSERVATORY_SELLER_RETEST_ENABLED = "true";
    delete process.env.OBSERVATORY_SELLER_RETEST_TEST_LIST;
    delete process.env.OBSERVATORY_L1_CENSUS;
    // 本番と同じく Base が許可リストにある。
    process.env.OBSERVATORY_L1_DECLARED_QUERY_NETWORKS = "eip155:8453,base";
    await db.execute(
      sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events, x402_l1_purchases RESTART IDENTITY`,
    );
  });

  test("欄の無い依頼は今と同じ（クエリを足す・declared・ハッシュ）、欄が false の依頼は依頼の URL のまま払い、封筒と一致する", async () => {
    // 欄の無い依頼（今の cartcheck-2026-12-14-cases と同じ形）。
    const w0 = wall();
    const s0 = await run([req("mock-cartcheck-old")], w0.fetchImpl);
    assert.equal(s0.attempted, 1, JSON.stringify(s0));
    const paid0 = w0.seen.filter((s) => s.paid);
    assert.equal(paid0.length, 1);
    assert.equal(w0.seen[0]!.url, URL_BARE, "無払いの要求は依頼の URL");
    assert.equal(paid0[0]!.url, `${URL_BARE}?${DECLARED_QUERY}`, "欄の無い依頼は従来どおり宣言のクエリを足す");
    assert.deepEqual(paid0[0]!.envelope?.resource, { url: URL_BARE });
    const [row0] = await rowsFor("mock-cartcheck-old");
    assert.ok(row0);
    assert.equal(row0.status, "settle_failed", "12/22 の本番と同じ: 封筒と URL が食い違い 400");
    assert.equal(row0.http_status_paid, 400);
    assert.equal(row0.request_query, "declared");
    assert.equal(row0.request_query_sha256, createHash("sha256").update(DECLARED_QUERY, "utf8").digest("hex"));
    assert.ok(String(row0.request_query_sha256).startsWith("fc5190eaaef4ebf9"), "本番の行の requestQuerySha256（fc5190ea…）と同じ文字列");
    const shape0 = signedShape(paid0[0]!);

    // 欄が false の依頼（新しい cartcheck-2026-12-22-cases-r2 と同じ形）。
    const w1 = wall();
    const s1 = await run([req("mock-cartcheck-old"), req("mock-cartcheck-r2", { sendDeclaredQuery: false })], w1.fetchImpl);
    assert.equal(s1.attempted, 1, JSON.stringify(s1));
    const paid1 = w1.seen.filter((s) => s.paid);
    assert.equal(paid1.length, 1);
    assert.equal(paid1[0]!.url, URL_BARE, "欄が false なら有料の要求にクエリを足さない");
    assert.deepEqual(paid1[0]!.envelope?.resource, { url: paid1[0]!.url }, "(1) 呼ぶ URL と支払いの resource が一致");
    assert.ok(w1.seen.every((s) => !s.url.includes("?")));
    const [row1] = await rowsFor("mock-cartcheck-r2");
    assert.ok(row1);
    assert.equal(row1.status, "settle_claimed");
    assert.equal(row1.http_status_paid, 200);
    assert.equal(row1.request_query, "refused", "宣言は在ったが使わなかった");
    assert.equal(row1.has_sha_key, false, "足していない行にハッシュは付けない");
    assert.equal(row1.amount_units, AMOUNT);
    assert.equal(row1.pay_to, PAY_TO.toLowerCase());
    assert.equal(row1.network, BASE_CAIP2);
    assert.deepEqual(signedShape(paid1[0]!), shape0, "額・宛先・チェーン・封筒の形は欄で変わらない");
  });

  test("(3) 新しい id は 1 回だけ選ばれ、前の id は完了扱いのまま", async () => {
    const old = req("mock-cartcheck-old");
    const r2 = req("mock-cartcheck-r2", { sendDeclaredQuery: false });
    const w0 = wall();
    await run([old], w0.fetchImpl);
    assert.equal((await rowsFor(old.id)).length, 1);

    // 前の id は本物の nonce の行があるので完了扱い（日をまたいでも選ばれない）。
    const done = await sr.completedSellerRequestIds(db);
    assert.equal(done.has(old.id), true);
    assert.equal(done.has(r2.id), false);
    assert.deepEqual(
      sr.pendingSellerRetestRequests([old, r2], done, "2026-12-23").map((r) => r.id),
      [r2.id],
      "翌日（attemptedToday が空）でも前の id は選ばれない",
    );

    const w1 = wall();
    const s1 = await run([old, r2], w1.fetchImpl);
    assert.equal(s1.attempted, 1, JSON.stringify(s1));
    assert.equal(w1.seen.filter((s) => s.paid).length, 1);
    assert.equal((await rowsFor(r2.id)).length, 1);
    assert.equal((await rowsFor(old.id)).length, 1, "前の id はもう払わない");

    // 同じ実行をもう一度: どちらも払わない。
    const w2 = wall();
    const s2 = await run([old, r2], w2.fetchImpl);
    assert.equal(w2.seen.length, 0, JSON.stringify(s2));
    assert.equal((await rowsFor(r2.id)).length, 1);
    const done2 = await sr.completedSellerRequestIds(db);
    assert.equal(done2.has(old.id), true);
    assert.equal(done2.has(r2.id), true);
    assert.deepEqual(sr.pendingSellerRetestRequests([old, r2], done2, "2026-12-23"), []);
  });

  test("欄で送らなかった行は、影の仕分けで vet402_input（クエリを送らなかった落ち度）にしない", async () => {
    const r2 = req("mock-cartcheck-r2", { sendDeclaredQuery: false });
    const w = wall(JSON.stringify({ error: "missing unit" }));
    await run([r2], w.fetchImpl);
    const raw = rowsOf(
      await db.execute(sql`
        SELECT pu.raw_response_meta->>'answerShape' AS shape, pu.raw_response_meta->>'answerShapeSort' AS sort,
               pu.raw_response_meta->>'requestQuery' AS request_query
        FROM x402_l1_purchases pu WHERE pu.raw_response_meta->>'sellerRequestId' = ${r2.id} AND pu.auth_nonce IS NOT NULL`),
    );
    assert.equal(raw.length, 1);
    assert.equal(raw[0]!.request_query, "refused");
    assert.ok(raw[0]!.shape, JSON.stringify(raw[0]));
    assert.ok(raw[0]!.sort, JSON.stringify(raw[0]));
    assert.notEqual(raw[0]!.sort, "vet402_input", JSON.stringify(raw[0]));
  });
}
