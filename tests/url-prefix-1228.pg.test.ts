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
    return readKeylessDailyCount((await keylessDailyIpHash(ip))!, "check");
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
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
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
    await ctx.db.execute(ctx.sql`INSERT INTO keyless_daily_usage (ip_hash, day, count) VALUES (${`check:${await keylessDailyIpHash(ip)}`}, ${utcDay()}::date, 1000)`);
    assert.equal((await check(checkReq(ip))).status, 402, "前提: 同じ呼び手の /api/v1/check は 402");
    for (const h of [{}, { "payment-signature": "e30=" }, { "x-payment": "e30=" }, { authorization: "Payment abc" }] as Record<string, string>[]) {
      const res = await GET(textReq(ip, WITH_VERDICT_URL, h));
      assert.equal(res.status, 429, JSON.stringify(h));
      const body = await res.text();
      assert.match(body, /used its 1,000 free checks[\s\S]*00:00 UTC on \d{4}-\d{2}-\d{2}[\s\S]*https:\/\/vet402\.com\/signup\S*\n[\s\S]*Authorization: Bearer/);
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
    await ctx.db.execute(ctx.sql`INSERT INTO keyless_daily_usage (ip_hash, day, count) VALUES (${`check:${await keylessDailyIpHash(ip)}`}, ${utcDay()}::date, 1000)`);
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

  // Next は rewrite の後も request.url に打たれたままの URL を残す（2026-12-28 next start で実測）。
  test("route に届いた request.url の問い合わせの文字列は、答え・ヘッダ・記録・画面のログに出ない", async () => {
    const ctx = await setup();
    const { GET } = await import("@/app/check/text/route");
    const { readFileSync } = await import("node:fs");
    const code = readFileSync("src/app/check/text/route.ts", "utf8").replace(/^\s*\/\/.*$/gm, "");
    assert.doesNotMatch(code, /request\.(?:url|nextUrl)/);
    const logged: string[] = [];
    const real = { log: console.log, warn: console.warn, error: console.error, info: console.info };
    for (const k of Object.keys(real) as (keyof typeof real)[]) console[k] = (...a: unknown[]) => void logged.push(a.map(String).join(" "));
    let seen = "";
    try {
      const res = await GET(
        new NextRequest(`https://vet402.com/https:/seller-with-record.example/v1/x?k=SEKRIT`, {
          headers: { "x-real-ip": "198.51.100.36", "x-vet402-check-target": WITH_VERDICT_URL, "x-vet402-check-dropped": "1" },
        }),
      );
      assert.equal(res.status, 200);
      seen = `${await res.text()}${[...res.headers].join()}${JSON.stringify(await usage(ctx))}`;
    } finally {
      Object.assign(console, real);
    }
    const hosts = JSON.stringify(await ctx.db.execute(ctx.sql`SELECT * FROM host_lookup_daily`));
    assert.match(hosts, /seller-with-record/);
    assert.ok(!`${seen}${hosts}${logged.join()}`.includes("SEKRIT"));
  });

  // 2026-12-28 点検の再現: クエリつきの出品は別の物。2回買って2回届いた URL に「まだ払っていない」と答えていた。
  test("クエリつきの出品: 捨てた後の住所の答えを、完全な URL の答えに見せない（本物の読み方と DB）", async () => {
    const { db, sql } = await setup();
    const { setMcpDepsForTest } = await import("@/lib/mcp/deps");
    setMcpDepsForTest(null);
    const C = await import("@/lib/ids/canonical");
    const { proxy } = await import("@/proxy");
    const { GET } = await import("@/app/check/text/route");
    const { GET: check } = await import("@/app/api/v1/check/route");
    const { URL_PREFIX_FULL_URL_NEXT } = await import("@/lib/url-prefix/answer-refusal");
    const pay = `0x${"ab".repeat(20)}`;
    const clean = async () => {
      await db.execute(sql`DELETE FROM x402_l1_purchases WHERE pay_to = ${pay}`);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE resource_key LIKE 'urlprefix-%'`);
    };
    const add = async (url: string, seq: number) => {
      const r = (await db.execute(sql`INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset, status, canonical_url, resource_id, endpoint_hash, payee_id)
        VALUES (${`urlprefix-${seq}`}, ${url}, 'cdp_bazaar', 'GET', 'eip155:8453', ${pay}, '1000', '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', 'active', ${C.canonicalUrl(url)!.url}, ${C.resourceId("GET", url)}, ${C.endpointHash(url)}, ${C.payeeId("eip155:8453", pay)}) RETURNING id::text AS id`)) as unknown as { rows?: { id: string }[] };
      const id = (r.rows ?? (r as unknown as { id: string }[]))[0]!.id;
      for (let i = 0; i < 2; i++)
        await db.execute(sql`INSERT INTO x402_l1_purchases (endpoint_id, status, network, pay_to, tx_hash, http_status_paid, payload_non_empty, settlement_verified, attempted_at)
          VALUES (${id}::uuid, 'settled', 'eip155:8453', ${pay}, ${`0x${(1228_0000 + seq * 10 + i).toString(16).padStart(64, "0")}`}, 200, true, true, now() - interval '3 days')`);
    };
    let n = 40;
    const prefixed = async (path: string) => {
      const p = await proxy(new NextRequest(`https://vet402.com${path}`));
      const headers: Record<string, string> = { "x-real-ip": `198.51.100.${++n}` };
      for (const k of ["x-vet402-check-target", "x-vet402-check-dropped"]) {
        const v = p.headers.get(`x-middleware-request-${k}`);
        if (v) headers[k] = v;
      }
      return (await (await GET(new NextRequest(p.headers.get("x-middleware-rewrite")!, { headers }))).text()).split("\n");
    };
    await clean();
    try {
      // 1. 出品はクエリつきだけ
      await add("https://urlprefix-q.example/x?type=b", 1);
      const full = await (await check(new NextRequest(`https://vet402.com/api/v1/check?url=${encodeURIComponent("https://urlprefix-q.example/x?type=b")}`, { headers: { "x-real-ip": "198.51.100.40" } }))).json();
      assert.deepEqual([full.not_in_catalog, full.delivery?.paid_attempts, full.delivery?.delivered], [false, 2, 2], "前提: 完全な URL には記録がある");
      const cut = await prefixed("/https:/urlprefix-q.example/x?type=b");
      assert.equal(cut[0], "CHECK THE FULL URL. vet402 has no record for the address without the part that was dropped. It did not look up the full URL.");
      assert.ok(cut.some((l) => l.startsWith(`Next: ${URL_PREFIX_FULL_URL_NEXT} `)));
      assert.doesNotMatch(cut.join("\n"), /not paid it|type=b|No paid test/);
      // 2. 出品はクエリの無い方だけ。その判定は、クエリつきの URL の判定ではない
      await add("https://urlprefix-r.example/x", 2);
      const bare = await prefixed("/https:/urlprefix-r.example/x");
      const other = await prefixed("/https:/urlprefix-r.example/x?type=b");
      const word = bare[0]!.split(".")[0]!;
      assert.match(word, /^(?:ALLOW|WARN|BLOCK)$/);
      assert.ok(other[0]!.startsWith(`CHECK THE FULL URL. vet402 did not look up the full URL. For the address without the part that was dropped, the answer is ${word}: `), other[0]);
      assert.doesNotMatch(bare.join("\n"), /dropped|full URL/);
    } finally {
      await clean();
    }
  });
}
