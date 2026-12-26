// ============================================================
// クエリ付きの URL を出品に結び付ける（2026-12-07）——本物の DB で、route まで通す。
//
// SDK の pay()・payChecked()・safePay() は実際に払う URL（`?address=0x…` など）で /resolve と
// /resources/{id}/decision を引く。目録の出品の多くはクエリなしで載っているので、以前はクエリ付きの問いが全部
// 「記録なし」になり、safePay の代わりの売り手も出なかった。規則（src/lib/resolve/lookup.ts listingUrlCandidates）:
//   1. クエリ込みの正規形で一致する出品を先に使う
//   2. 外れたら、クエリを全部外した正規形で一致する出品
//   クエリの一部だけを外す候補は作らないので、別の出品のクエリには写らない。
//
// Run: TEST_DATABASE_URL=postgres://localhost:5432/vet402test \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/query-url-binding.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("query url binding (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.PROXY_HEADER_SOURCE = "generic";

  test("query url binding end to end", async (t) => {
    const { syncCatalog } = await import("@/lib/observatory/catalog-sync");
    const { parseCatalogItem } = await import("@/lib/observatory/catalog-source");
    const { getDb } = await import("@/lib/db/client");
    const { decisionCache } = await import("@/lib/decision/cache");
    const { resolve } = await import("@/lib/resolve/lookup");
    const { productionMcpDeps, setMcpDepsForTest } = await import("@/lib/mcp/deps");
    const { listingCategoryKey } = await import("@/lib/alternatives/match");
    const { GET: checkGET } = await import("@/app/api/v1/check/route");
    const { GET: decisionAliasGET } = await import("@/app/api/v1/decision/route");
    const { GET: resolveGET } = await import("@/app/api/v1/resolve/route");
    const { POST: presignPOST } = await import("@/app/api/v1/check/presign/route");
    const { GET: decisionGET } = await import("@/app/api/v1/resources/[resourceId]/decision/route");
    const { __setCheckSellerCacheForTests } = await import("@/lib/api/check-seller-cache");
    const { NextRequest } = await import("next/server");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    const rows = (raw: unknown) => (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];

    await db.execute(
      sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_l1_purchases, x402_delisting_events, x402_resource_aliases, ip_rate_limits, client_usage_daily, decision_lookups, decision_lookup_callers`,
    );
    const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
    const accepts = [{ amount: "10000", asset: USDC, network: "eip155:8453", payTo: "0x" + "22".repeat(20) }];
    const PLAIN = "https://risk.example/v1/risk-lite"; // クエリなしで登録（本番の token-risk と同じ形）
    const QA = "https://quote.example/api?type=a"; // クエリ込みで登録
    const QB = "https://quote.example/api?type=b"; // 同じパス（同じ resource_key）の別の出品。別の情報源から
    const items = [parseCatalogItem({ resource: PLAIN, accepts }), parseCatalogItem({ resource: QA, accepts })];
    await syncCatalog({ fetchResult: { items, totalCount: items.length, fetchedCount: items.length, complete: true }, today: "2026-12-07" });
    // Bazaar と Circle は resource_key ごとに 1 行。同じパスで別のクエリの出品は、ほかの情報源の行として入れる。
    const { resourceId, endpointHash } = await import("@/lib/ids/canonical");
    await db.execute(sql`
      INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, status, canonical_url, resource_id, endpoint_hash, last_seen_at)
      VALUES ('quote.example/api', ${QB}, 'mpp', 'GET', 'eip155:8453', ${"0x" + "33".repeat(20)}, '10000', 'active', ${QB}, ${resourceId("GET", QB)}, ${endpointHash(QB)}, now())`);

    const obs = async (url: string) =>
      String(rows(await db.execute(sql`SELECT id::text AS id FROM x402_endpoints WHERE canonical_url = ${url}`))[0].id);
    const plainId = await obs(PLAIN);
    const qaId = await obs(QA);
    const qbId = await obs(QB);
    // 判定は本物の decide のまま（L0 も L1 も無い出品は WARN）。ALLOW/WARN/BLOCK の決め方には触れない。
    const seed = () => decisionCache.clear();

    // WARN の出品（PLAIN）に代わりの売り手を 2 件。同じ用途（カテゴリ）・ALLOW・届いた行あり・別ホスト。
    const category = listingCategoryKey(PLAIN);
    const altRow = (host: string) => ({
      host,
      resourceUrl: `https://${host}/v1/risk-lite`,
      network: "eip155:8453",
      deliveredCount: 5,
      lastDeliveredAt: "2026-12-06T00:00:00.000Z",
      inputShapeHash: null,
      endpointId: `00000000-0000-0000-0000-00000000000${host.length % 10}`,
      recommendation: "ALLOW" as const,
      schemaHash: null,
      categoryKey: category,
      payTo: null,
    });
    const index = { asOf: "2026-12-07T00:00:00.000Z", windowDays: 30, rows: [altRow("alt-one.example"), altRow("alt-two-x.example")] };
    setMcpDepsForTest({ ...productionMcpDeps(), verdictAlternativesIndex: async () => index, verdictAlternativesGate: undefined });
    // check の 60 秒キャッシュ（unstable_cache）は tsx では動かない。毎回読む。
    __setCheckSellerCacheForTests(((fn: (...a: unknown[]) => unknown) => fn) as never);

    let ip = 0;
    const headers = () => ({ "x-forwarded-for": `198.51.100.${(++ip % 250) + 1}` });
    const check = async (url: string, path = "/api/v1/check") => {
      seed();
      const req = new NextRequest(`http://localhost${path}?url=${encodeURIComponent(url)}`, { headers: headers() });
      const res = path === "/api/v1/check" ? await checkGET(req) : await decisionAliasGET(req);
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    const essential = (b: Record<string, unknown>) => ({
      recommendation: b.recommendation,
      reason_codes: b.reason_codes,
      canonical_url: b.canonical_url,
      record_url: b.record_url,
      not_in_catalog: b.not_in_catalog,
      alternatives: b.alternatives,
    });

    const PLAIN_Q = `${PLAIN}?address=${USDC}`;

    try {
      await t.test("resolve: クエリ付きでも、クエリなしで登録された出品に結び付く（canonical_url は出品の URL）", async () => {
        const bare = await resolve(PLAIN);
        const withQ = await resolve(PLAIN_Q);
        assert.equal(bare.resource?.observatory_id, plainId);
        assert.equal(withQ.resource?.observatory_id, plainId);
        assert.equal(withQ.resource?.resource_id, bare.resource?.resource_id);
        assert.equal(withQ.resource?.canonical_url, PLAIN);
        // method を名乗っても同じ（SDK は method=GET を付ける）
        assert.equal((await resolve(PLAIN_Q, { method: "GET" })).resource?.observatory_id, plainId);
        // 可変のクエリ（sig 等）と混ざっても同じ
        assert.equal((await resolve(`${PLAIN}?sig=xyz&address=${USDC}`)).resource?.observatory_id, plainId);
      });

      await t.test("check: クエリ付き URL がクエリなしと同じ判定と alternatives を返す", async () => {
        const bare = await check(PLAIN);
        const withQ = await check(PLAIN_Q);
        assert.equal(bare.status, 200, JSON.stringify(bare.body));
        assert.equal(withQ.status, 200, JSON.stringify(withQ.body));
        assert.equal(bare.body.recommendation, "WARN");
        assert.equal((bare.body.alternatives as unknown[]).length, 2);
        assert.deepEqual(essential(withQ.body), essential(bare.body));
        assert.equal(withQ.body.canonical_url, PLAIN);
      });

      await t.test("decision?url=（check の別名）も同じ", async () => {
        const bare = await check(PLAIN, "/api/v1/decision");
        const withQ = await check(PLAIN_Q, "/api/v1/decision");
        assert.equal(withQ.status, 200, JSON.stringify(withQ.body));
        assert.deepEqual(essential(withQ.body), essential(bare.body));
      });

      await t.test("SDK と同じ経路: /resolve?q=<クエリ付き>&method=GET → /resources/{id}/decision?role=payer&url=<クエリ付き>", async () => {
        const r = await resolveGET(
          new NextRequest(`http://localhost/api/v1/resolve?q=${encodeURIComponent(PLAIN_Q)}&method=GET`, { headers: headers() }),
        );
        assert.equal(r.status, 200);
        const body = (await r.json()) as { resource?: { resource_id?: string; canonical_url?: string } };
        const rid = body.resource?.resource_id;
        assert.ok(rid, JSON.stringify(body));
        assert.equal(body.resource?.canonical_url, PLAIN);
        seed();
        const d = await decisionGET(
          new NextRequest(`http://localhost/api/v1/resources/${rid}/decision?role=payer&amount_usd=0.01&max_per_tx_usd=1&url=${encodeURIComponent(PLAIN_Q)}`, {
            headers: headers(),
          }),
          { params: Promise.resolve({ resourceId: rid! }) },
        );
        const db2 = (await d.json()) as Record<string, unknown>;
        assert.equal(d.status, 200, JSON.stringify(db2));
        assert.equal(db2.recommendation, "WARN");
        // 以前はここで resolve が外れ、SDK は生の URL から id を作って 404 not_found（host_known: true）だった
        assert.equal((db2.subject as { canonical_url?: string } | undefined)?.canonical_url ?? PLAIN, PLAIN);
      });

      await t.test("presign: クエリ付きの resource でも同じ判定", async () => {
        const send = async (resource: string) => {
          seed();
          const res = await presignPOST(
            new NextRequest("http://localhost/api/v1/check/presign", {
              method: "POST",
              headers: { ...headers(), "content-type": "application/json" },
              body: JSON.stringify({ x402Version: 2, resource: { url: resource }, accepts: [{ scheme: "exact", ...accepts[0], maxTimeoutSeconds: 60 }] }),
            }),
          );
          return { status: res.status, body: (await res.json()) as Record<string, unknown> };
        };
        const bare = await send(PLAIN);
        const withQ = await send(PLAIN_Q);
        assert.equal(bare.status, 200, JSON.stringify(bare.body));
        assert.equal(withQ.status, 200, JSON.stringify(withQ.body));
        const verdictOf = (b: Record<string, unknown>) => (b.check as Record<string, unknown> | undefined)?.recommendation ?? b.recommendation;
        assert.equal(verdictOf(bare.body), "WARN", JSON.stringify(bare.body).slice(0, 400));
        assert.equal(verdictOf(withQ.body), verdictOf(bare.body));
      });

      await t.test("クエリ込みで登録された出品は、そのクエリで結び付く（名前が足されても・並びが違っても）", async () => {
        assert.equal((await resolve(QA)).resource?.observatory_id, qaId);
        assert.equal((await resolve(QB)).resource?.observatory_id, qbId);
        const more = await resolve(`https://quote.example/api?address=${USDC}&type=a`);
        assert.equal(more.resource?.observatory_id, qaId);
        assert.equal(more.resource?.canonical_url, QA);
        assert.equal((await resolve(`https://quote.example/api?type=b&address=${USDC}`, { method: "GET" })).resource?.observatory_id, qbId);
        assert.equal((await check(`${QA}&address=${USDC}`)).body.canonical_url, QA);
        assert.equal((await check(`${QB}&address=${USDC}`)).body.canonical_url, QB);
        assert.match(String((await check(`${QB}&address=${USDC}`)).body.record_url), new RegExp(qbId));
      });

      await t.test("別の出品のクエリと取り違えない", async () => {
        // 登録の無いクエリ値: クエリなしの出品も無いので、どちらにも写らない
        const c = await resolve("https://quote.example/api?type=c");
        assert.equal(c.resource, undefined);
        // クエリなしの問いは、クエリ込みの出品に写らない
        assert.equal((await resolve("https://quote.example/api")).resource, undefined);
        // 名前が同じで値が 2 つ: 両方の出品を満たすが、取り違えずに決まった 1 件（狭さが同じなら掲載中・新しい順）
        // ではなく、ここでは片方の値だけの問いが他方に写らないことを見る
        assert.notEqual((await resolve(`https://quote.example/api?type=a&address=${USDC}`)).resource?.observatory_id, qbId);
        assert.notEqual((await resolve(`https://quote.example/api?type=b&address=${USDC}`)).resource?.observatory_id, qaId);
        const cc = await check("https://quote.example/api?type=c");
        assert.equal(cc.body.not_in_catalog, true);
        assert.equal(cc.body.recommendation, null);
        // クエリ付きの PLAIN が quote.example の出品に写らない（逆も）
        assert.equal((await resolve(PLAIN_Q)).resource?.observatory_id, plainId);
      });
    } finally {
      setMcpDepsForTest(null);
      __setCheckSellerCacheForTests(null as never);
    }
  });
}
