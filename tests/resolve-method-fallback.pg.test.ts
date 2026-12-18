// ============================================================
// 2026-12-16: GET /api/v1/resolve?method=POST で、GET でしか載っていない URL を引いたとき。
//   - トップレベルの resource は今までどおり無い（SDK・MCP は resource.resource_id を払う method の id として判定に使う）
//   - method_fallback に GET の行（matched_method・requested_method・resource）が載る
//   - 完全一致の応答は変わらない・どの method の行も無い URL は今までどおり resource 無し
//   - check・presign・diagnose が読む resolve()（methodFallback なし）には載らない
// Run: TEST_DATABASE_URL=postgres://localhost/<scratch> npx tsx --test --test-force-exit tests/resolve-method-fallback.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("resolve method fallback (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.PROXY_HEADER_SOURCE = "generic";

  test("resolve method fallback end to end", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { resolve } = await import("@/lib/resolve/lookup");
    const { GET: resolveGET } = await import("@/app/api/v1/resolve/route");
    const { NextRequest } = await import("next/server");
    const { resourceId, endpointHash } = await import("@/lib/ids/canonical");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_resource_aliases, ip_rate_limits, client_usage_daily`);

    const URL_ = "https://agents.seller.example/api/pay/x402";
    const BOTH = "https://agents.seller.example/api/both";
    const PAY_TO = "0x" + "22".repeat(20);
    const insert = async (url: string, key: string, method: string, status: string, firstSeen: string, source: string) => {
      await db.execute(sql`
        INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, status, canonical_url, resource_id, endpoint_hash, first_seen_at, last_seen_at)
        VALUES (${key}, ${url}, ${source}, ${method}, 'eip155:42220', ${PAY_TO}, '10000', ${status}, ${url}, ${resourceId(method, url)}, ${endpointHash(url)}, ${firstSeen}::timestamptz, now())`);
    };
    // 本番の形: GET の行が 2 本（同じ resource_id・別の情報源）。POST の行は無い。
    await insert(URL_, "agents.seller.example/api/pay/x402", "GET", "active", "2026-12-15T06:00:00Z", "cdp_bazaar");
    await insert(URL_, "agents.seller.example/api/pay/x402", "GET", "active", "2026-12-10T01:31:00Z", "mpp");
    await insert(BOTH, "agents.seller.example/api/both", "GET", "active", "2026-12-01T00:00:00Z", "cdp_bazaar");
    await insert(BOTH, "agents.seller.example/api/both", "POST", "active", "2026-12-02T00:00:00Z", "mpp");

    let ip = 0;
    const call = async (q: string, method?: string) => {
      const qs = `q=${encodeURIComponent(q)}${method ? `&method=${method}` : ""}`;
      const r = await resolveGET(new NextRequest(`http://localhost/api/v1/resolve?${qs}`, { headers: { "x-forwarded-for": `198.51.100.${(++ip % 250) + 1}` } }));
      assert.equal(r.status, 200);
      return (await r.json()) as Record<string, unknown> & {
        resource?: { resource_id: string; method: string };
        method_fallback?: { matched_method: string; requested_method: string; resource: { resource_id: string; method: string; first_seen: string } };
        endpoints?: unknown[];
        not_found?: unknown;
      };
    };

    await t.test("基準1: GET だけの URL を method=POST で引くと、resource は無く method_fallback に GET の行", async () => {
      const b = await call(URL_, "POST");
      assert.equal(b.resource, undefined, "トップレベルの resource は今までどおり無い");
      assert.equal(b.method_fallback?.matched_method, "GET");
      assert.equal(b.method_fallback?.requested_method, "POST");
      assert.equal(b.method_fallback?.resource.resource_id, resourceId("GET", URL_));
      assert.equal(b.method_fallback?.resource.method, "GET");
      assert.match(String(b.method_fallback?.resource.first_seen), /^2026-12-10/, "同じ resource の中は古い方");
      assert.equal(b.not_found, undefined);
    });

    await t.test("小文字の method=post でも同じ", async () => {
      const b = await call(URL_, "post");
      assert.equal(b.method_fallback?.requested_method, "POST");
    });

    await t.test("check・presign・diagnose の読み（resolve に methodFallback なし）には載らない", async () => {
      const r = await resolve(URL_, { method: "POST" });
      assert.equal(r.resource, undefined);
      assert.equal("method_fallback" in r, false);
      const s = await resolve(URL_, { method: "POST", skipDomainEndpointsOnResourceHit: true });
      assert.equal("method_fallback" in s, false);
    });

    await t.test("基準2: 完全一致なら resource を返し、method_fallback は付かない（応答の形は今までと同じ）", async () => {
      const get = await call(URL_, "GET");
      assert.equal(get.resource?.resource_id, resourceId("GET", URL_));
      assert.equal("method_fallback" in get, false);
      const post = await call(BOTH, "POST");
      assert.equal(post.resource?.resource_id, resourceId("POST", BOTH));
      assert.equal("method_fallback" in post, false);
      const plain = await call(URL_);
      assert.equal(plain.resource?.resource_id, resourceId("GET", URL_));
      assert.equal("method_fallback" in plain, false);
      // route の本文は、methodFallback を渡さない resolve() の本文と同じ鍵を持つ
      const lib = await resolve(BOTH, { method: "POST" });
      assert.deepEqual(Object.keys(post).sort(), Object.keys(lib).sort());
    });

    await t.test("基準3: どの method の行も無い URL は、今までどおり resource も method_fallback も無い", async () => {
      const b = await call("https://nobody.example/api/x", "POST");
      assert.equal(b.resource, undefined);
      assert.equal("method_fallback" in b, false);
      assert.ok(b.not_found, "not_found は今までどおり");
      const sameHost = await call("https://agents.seller.example/api/other", "POST");
      assert.equal(sameHost.resource, undefined);
      assert.equal("method_fallback" in sameHost, false, "同じホストの別のパスは使わない");
    });
  });
}
