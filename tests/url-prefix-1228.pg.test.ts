// 案2（2026-12-28）: 文字の口が /api/v1/check と同じ枠・同じ数え方を通り、支払いに触れないことを、本物の route と DB で確かめる。
// Run: TEST_DATABASE_URL=postgresql://localhost/<使い捨て> npx tsx --test --test-force-exit --test-concurrency=1 tests/url-prefix-1228.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { keylessVerdictDeps, WITH_VERDICT_URL } from "./helpers/keyless-verdict-deps";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("url prefix (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? "url-prefix-pepper";
  process.env.KEYLESS_DAILY_X402 = "1";
  // 払える設定（/api/v1/check なら 402 と payTo が出る）にしておき、それでも文字の口には出ないことを見る
  const PAYTO = "0x1111111111111111111111111111111111111111";
  process.env.PAID_CHECK_BASE_PAYTO = PAYTO;
  process.env.CDP_API_KEY_ID = "test-key-id";
  process.env.CDP_API_KEY_SECRET = "gwrAzv+S9djcR8qZOUYBHU2R899xB4LyjHEnyHjtWxhGheBgssJP6A3GwOglg5js82tCuMVU9L6sKxgJ1I0RQw==";

  const pending: Array<() => Promise<unknown>> = [];
  async function setup() {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { setMcpDepsForTest } = await import("@/lib/mcp/deps");
    const { __setCheckSellerCacheForTests } = await import("@/lib/api/check-seller-cache");
    const { setAfterResponseSchedulerForTest } = await import("@/lib/util/after-response");
    setMcpDepsForTest(keylessVerdictDeps());
    __setCheckSellerCacheForTests(((fn: () => Promise<unknown>) => async () => fn()) as never);
    pending.length = 0;
    setAfterResponseSchedulerForTest((task) => pending.push(task));
    const db = getDb()!;
    await db.execute(sql`TRUNCATE keyless_daily_usage, x402_overage_payments, ip_rate_limits, client_usage_daily, host_lookup_daily`);
    return { db, sql };
  }
  async function used(ip: string) {
    const { readKeylessDailyCount } = await import("@/lib/keyless-daily/usage");
    const { keylessDailyIpHash } = await import("@/lib/api/keyless-callers");
    return readKeylessDailyCount((await keylessDailyIpHash(ip))!);
  }
  async function usage(ctx: Awaited<ReturnType<typeof setup>>) {
    for (const t of pending.splice(0)) await t();
    const r = (await ctx.db.execute(ctx.sql`SELECT client, route, count::int AS n FROM client_usage_daily ORDER BY 1, 2`)) as unknown as { rows?: unknown[] };
    return [...(r.rows ?? (r as unknown as unknown[]))] as { client: string; route: string; n: number }[];
  }
  const textReq = (ip: string, url = WITH_VERDICT_URL, headers: Record<string, string> = {}) =>
    new NextRequest("https://vet402.com/check/text", { headers: { "x-real-ip": ip, "x-vet402-check-target": url, ...headers } });
  const checkReq = (ip: string) =>
    new NextRequest(`https://vet402.com/api/v1/check?url=${encodeURIComponent(WITH_VERDICT_URL)}`, { headers: { "x-real-ip": ip } });
  const PAY_WORDS = /payTo|accepts|x402Version|USDC/;

  test("1回ずつ同じ日の枠を使い、数える名前だけ rest:url-prefix", async () => {
    const ctx = await setup();
    const { GET } = await import("@/app/check/text/route");
    const { GET: check } = await import("@/app/api/v1/check/route");
    const ip = "198.51.100.31";
    const res = await GET(textReq(ip));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.equal(res.headers.get("x-robots-tag"), "noindex");
    assert.match(await res.text(), /^ALLOW\. /);
    assert.equal(await used(ip), 1);
    assert.equal((await check(checkReq(ip))).status, 200);
    assert.equal(await used(ip), 2, "同じ 1 つの枠");
    const rows = await usage(ctx);
    assert.deepEqual(rows, [{ client: "other", route: "rest:check", n: 1 }, { client: "other", route: "rest:url-prefix", n: 1 }]);
    const hosts = (await ctx.db.execute(ctx.sql`SELECT host, count::int AS n FROM host_lookup_daily`)) as unknown as { rows?: unknown[] };
    assert.deepEqual([...(hosts.rows ?? (hosts as unknown as unknown[]))], [{ host: "seller-with-record.example", n: 2 }]);
  });

  test("日の枠を超えたら 429 と文字。支払いのヘッダを付けても払いに進まない", async () => {
    const ctx = await setup();
    const { GET, HEAD } = await import("@/app/check/text/route");
    const { GET: check } = await import("@/app/api/v1/check/route");
    const { keylessDailyIpHash } = await import("@/lib/api/keyless-callers");
    const { utcDay } = await import("@/lib/api/keyless-week");
    const ip = "198.51.100.32";
    await ctx.db.execute(ctx.sql`INSERT INTO keyless_daily_usage (ip_hash, day, count) VALUES (${await keylessDailyIpHash(ip)}, ${utcDay()}::date, 100)`);
    assert.equal((await check(checkReq(ip))).status, 402, "前提: 同じ呼び手の /api/v1/check は 402");
    for (const h of [{}, { "payment-signature": "e30=" }, { "x-payment": "e30=" }, { authorization: "Payment abc" }] as Record<string, string>[]) {
      const res = await GET(textReq(ip, WITH_VERDICT_URL, h));
      assert.equal(res.status, 429, JSON.stringify(h));
      const body = await res.text();
      assert.match(body, /used its 100 free checks[\s\S]*00:00 UTC on \d{4}-\d{2}-\d{2}[\s\S]*https:\/\/vet402\.com\/signup\S*\n[\s\S]*Authorization: Bearer/);
      assert.doesNotMatch(body, PAY_WORDS);
      assert.doesNotMatch(body, /ALLOW|WARN|BLOCK/);
      const names = [...res.headers.keys()].join(" ");
      assert.doesNotMatch(names, /payment|www-authenticate/i);
      const retry = Number(res.headers.get("retry-after"));
      assert.ok(retry > 0 && retry <= 86_400);
    }
    const head = await HEAD(textReq(ip));
    assert.equal(head.status, 429);
    assert.equal(await head.text(), "");
    const paid = (await ctx.db.execute(ctx.sql`SELECT count(*)::int AS n FROM x402_overage_payments`)) as unknown as { rows?: { n: number }[] };
    assert.equal((paid.rows ?? (paid as unknown as { n: number }[]))[0]!.n, 0);
    // 記録の無い URL は、/api/v1/check と同じく枠の先でも答える
    const none = await GET(textReq(ip, "https://nobody-here.example/x"));
    assert.equal(none.status, 200);
    assert.match(await none.text(), /^NO RECORD\. /);
  });

  test("文字で案内した道（Authorization: Bearer）は、有効な鍵なら日の枠の外", async () => {
    const ctx = await setup();
    const { GET } = await import("@/app/check/text/route");
    const { setResolveApiKeyAttemptOverrideForTest } = await import("@/lib/api/keyless-check-route");
    const { keylessDailyIpHash } = await import("@/lib/api/keyless-callers");
    const { utcDay } = await import("@/lib/api/keyless-week");
    const ip = "198.51.100.35";
    await ctx.db.execute(ctx.sql`INSERT INTO keyless_daily_usage (ip_hash, day, count) VALUES (${await keylessDailyIpHash(ip)}, ${utcDay()}::date, 100)`);
    setResolveApiKeyAttemptOverrideForTest(async (request) =>
      request.headers.get("authorization") === "Bearer good"
        ? ({ kind: "valid", ctx: { apiKeyId: "00000000-0000-4000-8000-0000000000aa" } } as never)
        : { kind: "none" },
    );
    try {
      assert.equal((await GET(textReq(ip))).status, 429);
      const res = await GET(textReq(ip, WITH_VERDICT_URL, { authorization: "Bearer good" }));
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("x-vet402-key"), "valid");
    } finally {
      setResolveApiKeyAttemptOverrideForTest(null);
    }
  });

  test("毎分の枠は /api/v1/check と 1 つ。429 は文字と Retry-After", async () => {
    const ctx = await setup();
    const { GET } = await import("@/app/check/text/route");
    const { GET: check } = await import("@/app/api/v1/check/route");
    const ip = "198.51.100.33";
    for (let i = 0; i < 60; i++) assert.equal((await (i % 2 ? GET(textReq(ip)) : check(checkReq(ip)))).status, 200);
    const res = await GET(textReq(ip));
    assert.equal(res.status, 429);
    assert.match(await res.text(), /limited to 60 a minute per IP\. Try again in \d+ seconds\./);
    assert.ok(Number(res.headers.get("retry-after")) > 0);
    assert.deepEqual((await usage(ctx)).filter((r) => r.client === "rate_limited"), [{ client: "rate_limited", route: "rest:url-prefix", n: 1 }]);
  });

  test("口へ直に来ても、同じ読み方で断る・POST は 405", async () => {
    await setup();
    const route = await import("@/app/check/text/route");
    assert.equal((await route.GET(new NextRequest("https://vet402.com/check/text"))).status, 400);
    assert.equal((await route.GET(textReq("198.51.100.34", "http://a.example/x"))).status, 400);
    const own = await route.GET(textReq("198.51.100.34", "https://vet402.com/x"));
    assert.equal(own.status, 400);
    assert.match(await own.text(), /address on vet402\.com/);
    const cut = await (await route.GET(textReq("198.51.100.34", `${WITH_VERDICT_URL}?k=SEKRIT`))).text();
    assert.ok(cut.includes("Note: ") && !cut.includes("SEKRIT"));
    assert.equal(route.POST!().status, 405);
  });
}
