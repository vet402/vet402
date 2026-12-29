// 調べられた先の host ごとの日次の件数（host_lookup_daily・2026-12-14・src/lib/api/host-lookup.ts）。
// 固定すること:
//   - 同じ host を 3 回 /api/v1/check → (day, host, caller_kind) の 1 行で count=3。表に IP・パス・鍵・user_id の列が無い
//   - 違う host・違う呼び手の種類は別の行。crawler と self-monitor を外した host ごとの数が 1 つの SELECT で出る
//   - 鍵ありの呼び出しは keyed（鍵 id はどの列にも残らない）。MCP の check_x402_seller は mcp
//   - resources/{id}/decision は掲載の canonical_url の host で数える
//   - 記録の DB 失敗（表への INSERT が例外）でも応答は同じ
//   - TS の host の規則（hostLookupHostOf）と censusHostSql が同じ結果
//   - 本番に流す SQL は 2 回流しても通る（冪等）
//
// Run: createdb vouch_hostlookup_test && DATABASE_URL=postgres:///vouch_hostlookup_test npx drizzle-kit push --force && \
//   KIZUNA_IRREVERSIBLE_OK=1 TEST_DATABASE_URL=postgres:///vouch_hostlookup_test \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/host-lookup-daily.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("host_lookup_daily (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("host_lookup_daily counts answered checks per (day, host, caller_kind) and keeps nothing else", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const { setAfterResponseSchedulerForTest } = await import("@/lib/util/after-response");
    const { createApiKey } = await import("@/lib/db/api-keys");
    const { syncCatalog } = await import("@/lib/observatory/catalog-sync");
    const { parseCatalogItem } = await import("@/lib/observatory/catalog-source");
    const { decisionCache } = await import("@/lib/decision/cache");
    const { censusHostSql } = await import("@/lib/observatory/retest-sellers-sql");
    const { normalizeResourceKey } = await import("@/lib/observatory/catalog-source");
    const { hostLookupHostOf } = await import("@/lib/api/host-lookup");
    const { GET: checkGET } = await import("@/app/api/v1/check/route");
    const { GET: decisionGET } = await import("@/app/api/v1/decision/route");
    const { GET: resourceDecisionGET } = await import("@/app/api/v1/resources/[resourceId]/decision/route");
    const { POST: mcpPOST } = await import("@/app/api/mcp/route");
    const { NextRequest } = await import("next/server");
    const { sql } = await import("drizzle-orm");

    const db = getDb()!;
    const rows = (raw: unknown) =>
      [...((Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[])];
    const psqlFile = (file: string) =>
      execFileSync("psql", [TEST_DB, "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql", file)], { stdio: "pipe" });

    // 本番に流す SQL そのものから作る（2 回目も通る）。
    await db.execute(sql`DROP TABLE IF EXISTS host_lookup_daily`);
    psqlFile("2026-12-14-host-lookup-daily.sql");
    psqlFile("2026-12-14-host-lookup-daily.sql");

    const pending: Array<() => Promise<void>> = [];
    setAfterResponseSchedulerForTest((task) => pending.push(task));
    const saved = {
      daily: process.env.KEYLESS_DAILY_X402,
      pepper: process.env.API_KEY_PEPPER,
      proxy: process.env.PROXY_HEADER_SOURCE,
    };
    delete process.env.KEYLESS_DAILY_X402;
    process.env.API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? "host-lookup-daily-pepper";
    process.env.PROXY_HEADER_SOURCE = "generic";
    t.after(async () => {
      setAfterResponseSchedulerForTest(null);
      decisionCache.clear();
      await db.execute(sql`DROP TRIGGER IF EXISTS host_lookup_daily_boom ON host_lookup_daily`);
      for (const [k, v] of [
        ["KEYLESS_DAILY_X402", saved.daily],
        ["API_KEY_PEPPER", saved.pepper],
        ["PROXY_HEADER_SOURCE", saved.proxy],
      ] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
    const drain = async () => {
      while (pending.length) await pending.shift()!();
    };

    await db.execute(
      sql`TRUNCATE host_lookup_daily, ip_rate_limits, x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events, x402_resource_aliases`,
    );

    // 掲載 1 件（resources/{id}/decision 用）。判定は decisionCache に置く。
    const LISTED_URL = "https://Listed-Seller.example:8443/api/v1/data?secret=1";
    const accept = { amount: "1000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", network: "eip155:8453", payTo: "0x" + "22".repeat(20) };
    await syncCatalog({
      fetchResult: {
        items: [parseCatalogItem({ resource: LISTED_URL, accepts: [accept], extensions: { bazaar: { info: { input: { method: "GET" } } } } })],
        totalCount: 1,
        fetchedCount: 1,
        complete: true,
      },
      today: "2026-12-14",
    });
    const listed = rows(await db.execute(sql`SELECT id::text AS id, resource_id, canonical_url FROM x402_endpoints`))[0];
    assert.ok(listed, "listing synced");
    const scoredAt = "2026-12-14T00:00:00.000Z";
    const result = {
      recommendation: "ALLOW",
      reason_codes: ["l0_pass"],
      reasons: [],
      facts: { l0: { status: "pass" }, l1: { n_attempts: 1, n_delivered: 1, last_attempt_at: null } },
      evidence: [],
      rules_version: "test",
      degraded: false,
      evidence_age: null,
      scoredAt,
      freshness: { l0: null, l1: null, l2: null },
      spending_halted: false,
      verified_terms: null,
      verified_pay_to_by_network: [],
      refunds: null,
      alternatives: [],
    };
    for (const halt of [0, 1]) {
      decisionCache.set(`${String(listed.id)}|payer|-|0|0|${halt}`, { result: result as never, expiresAt: Date.now() + 60_000 });
      decisionCache.set(`${String(listed.id)}|payer|-|0|0|noscore|${halt}`, { result: result as never, expiresAt: Date.now() + 60_000 });
    }

    let ipSeq = 10;
    const nextIp = () => `198.51.100.${++ipSeq}`;
    const check = async (url: string, ua: string, opts: { auth?: string; route?: "check" | "decision"; ip?: string } = {}) => {
      const headers: Record<string, string> = { "x-forwarded-for": opts.ip ?? nextIp(), "user-agent": ua };
      if (opts.auth) headers.authorization = `Bearer ${opts.auth}`;
      const path = opts.route === "decision" ? "/api/v1/decision" : "/api/v1/check";
      const get = opts.route === "decision" ? decisionGET : checkGET;
      const res = await get(new NextRequest(`http://localhost${path}?url=${encodeURIComponent(url)}`, { headers }));
      const text = await res.text();
      await drain();
      return { status: res.status, text };
    };
    const mcpCall = async (name: string, args: Record<string, unknown>, ua: string) => {
      const res = await mcpPOST(
        new NextRequest("http://localhost:3000/api/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2025-06-18",
            "x-real-ip": nextIp(),
            "user-agent": ua,
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: args } }),
        }),
      );
      const text = await res.text();
      await drain();
      return { status: res.status, text };
    };
    const table = async () =>
      rows(await db.execute(sql`SELECT day::text AS day, host, caller_kind, count::int AS count FROM host_lookup_daily ORDER BY host, caller_kind`));
    const today = new Date().toISOString().slice(0, 10);
    const UA_OTHER = "curl/8.4.0";
    const UA_CRAWLER = "Googlebot/2.1 (+http://www.google.com/bot.html)";
    const UA_SELF = "vet402-surface-consistency-canary/1.0";

    await t.test("表の列は day・host・caller_kind・count だけ（IP・パス・鍵・user_id の列は無い）", async () => {
      const cols = rows(
        await db.execute(sql`SELECT column_name FROM information_schema.columns WHERE table_name = 'host_lookup_daily' ORDER BY ordinal_position`),
      ).map((r) => String(r.column_name));
      assert.deepEqual(cols, ["day", "host", "caller_kind", "count"]);
    });

    await t.test("同じ host を 3 回 /check → count=3 の 1 行（パス・クエリ・ポート・大文字は落ちる）", async () => {
      for (const u of ["https://Same-Host.example/a?x=1", "https://same-host.example:9000/b", "https://same-host.example/c#f"]) {
        const r = await check(u, UA_OTHER);
        assert.equal(r.status, 200, r.text.slice(0, 300));
      }
      assert.deepEqual(await table(), [{ day: today, host: "same-host.example", caller_kind: "other", count: 3 }]);
    });

    await t.test("違う host・違う呼び手の種類は別の行。crawler と self-monitor を外した host ごとの数が出る", async () => {
      assert.equal((await check("https://other-host.example/x", UA_OTHER)).status, 200);
      assert.equal((await check("https://same-host.example/x", UA_CRAWLER)).status, 200);
      assert.equal((await check("https://same-host.example/x", UA_SELF)).status, 200);
      assert.equal((await check("https://crawled-only.example/x", UA_CRAWLER)).status, 200);
      // /api/v1/decision?url= も同じ口
      assert.equal((await check("https://other-host.example/y", UA_OTHER, { route: "decision" })).status, 200);
      assert.deepEqual(await table(), [
        { day: today, host: "crawled-only.example", caller_kind: "crawler", count: 1 },
        { day: today, host: "other-host.example", caller_kind: "other", count: 2 },
        { day: today, host: "same-host.example", caller_kind: "crawler", count: 1 },
        { day: today, host: "same-host.example", caller_kind: "other", count: 3 },
        { day: today, host: "same-host.example", caller_kind: "self-monitor", count: 1 },
      ]);
      // 報告にも書く SELECT（crawler と self-monitor を外した host ごとの数）
      const countable = rows(
        await db.execute(sql`SELECT host, sum(count)::int AS lookups FROM host_lookup_daily
                             WHERE caller_kind NOT IN ('crawler', 'self-monitor')
                             GROUP BY host ORDER BY host`),
      );
      assert.deepEqual(countable, [
        { host: "other-host.example", lookups: 2 },
        { host: "same-host.example", lookups: 3 },
      ]);
    });

    await t.test("鍵ありの呼び出しは keyed・鍵 id はどこにも残らない", async () => {
      const key = await createApiKey({ name: "host-lookup-keyed" });
      const r = await check("https://keyed-host.example/x", UA_OTHER, { auth: key.key });
      assert.equal(r.status, 200, r.text.slice(0, 300));
      const got = (await table()).filter((x) => x.host === "keyed-host.example");
      assert.deepEqual(got, [{ day: today, host: "keyed-host.example", caller_kind: "keyed", count: 1 }]);
      const leak = rows(
        await db.execute(sql`SELECT count(*)::int AS n FROM host_lookup_daily
                             WHERE host LIKE ${`%${key.id}%`} OR caller_kind LIKE ${`%${key.id}%`}`),
      )[0];
      assert.equal(leak?.n, 0);
    });

    await t.test("MCP の check_x402_seller は mcp・自社の監視は self-monitor・isError は数えない", async () => {
      const ok = await mcpCall("check_x402_seller", { url: "https://mcp-host.example/v1/x?q=1" }, "Claude-User/1.0");
      assert.equal(ok.status, 200, ok.text.slice(0, 300));
      const self = await mcpCall("check_x402_seller", { url: "https://mcp-host.example/v1/x" }, "kizuna-mcp-check/1");
      assert.equal(self.status, 200);
      const bad = await mcpCall("check_x402_seller", { url: "http://not-https.example/x" }, "Claude-User/1.0");
      assert.equal(bad.status, 200);
      assert.match(bad.text, /isError/);
      const got = (await table()).filter((x) => x.host === "mcp-host.example" || x.host === "not-https.example");
      assert.deepEqual(got, [
        { day: today, host: "mcp-host.example", caller_kind: "mcp", count: 1 },
        { day: today, host: "mcp-host.example", caller_kind: "self-monitor", count: 1 },
      ]);
    });

    await t.test("resources/{id}/decision は掲載の canonical_url の host で数える（鍵なし・鍵あり）", async () => {
      const call = async (auth?: string) => {
        const headers: Record<string, string> = { "x-forwarded-for": nextIp(), "user-agent": UA_OTHER };
        if (auth) headers.authorization = `Bearer ${auth}`;
        const res = await resourceDecisionGET(
          new NextRequest(`http://localhost/api/v1/resources/${String(listed.resource_id)}/decision`, { headers }),
          { params: Promise.resolve({ resourceId: String(listed.resource_id) }) },
        );
        const text = await res.text();
        await drain();
        return { status: res.status, text };
      };
      const keyless = await call();
      assert.equal(keyless.status, 200, keyless.text.slice(0, 300));
      const key = await createApiKey({ name: "host-lookup-resource" });
      const keyed = await call(key.key);
      assert.equal(keyed.status, 200, keyed.text.slice(0, 300));
      const got = (await table()).filter((x) => x.host === "listed-seller.example");
      assert.deepEqual(got, [
        { day: today, host: "listed-seller.example", caller_kind: "keyed", count: 1 },
        { day: today, host: "listed-seller.example", caller_kind: "other", count: 1 },
      ]);
    });

    await t.test("記録の DB 失敗（INSERT が例外）でも応答は今までどおり", async () => {
      const url = "https://failing-write.example/x";
      const before = await check(url, UA_OTHER);
      assert.equal(before.status, 200);
      await db.execute(sql`CREATE OR REPLACE FUNCTION host_lookup_daily_boom_fn() RETURNS trigger LANGUAGE plpgsql AS $$
                           BEGIN RAISE EXCEPTION 'host_lookup_daily boom'; END $$`);
      await db.execute(sql`CREATE TRIGGER host_lookup_daily_boom BEFORE INSERT ON host_lookup_daily
                           FOR EACH ROW EXECUTE FUNCTION host_lookup_daily_boom_fn()`);
      try {
        const during = await check(url, UA_OTHER);
        assert.equal(during.status, before.status);
        const strip = (s: string) => {
          const j = JSON.parse(s) as Record<string, unknown>;
          for (const k of ["as_of", "retrieved_at", "signature", "receipt", "verdict_receipt"]) delete j[k];
          return j;
        };
        assert.deepEqual(strip(during.text), strip(before.text));
        const mcp = await mcpCall("check_x402_seller", { url }, "Claude-User/1.0");
        assert.equal(mcp.status, 200);
        assert.doesNotMatch(mcp.text, /temporarily_unavailable/);
      } finally {
        await db.execute(sql`DROP TRIGGER IF EXISTS host_lookup_daily_boom ON host_lookup_daily`);
      }
      const got = (await table()).filter((x) => x.host === "failing-write.example");
      assert.deepEqual(got, [{ day: today, host: "failing-write.example", caller_kind: "other", count: 1 }], "失敗した回の行は増えない");
    });

    await t.test("日の無料枠の後: 判定なしの 200 は数え、402/429（答えを返さない）は数えない", async () => {
      for (const f of ["2026-11-16-keyless-callers-and-badge-fetches.sql", "2026-11-30-paid-check.sql", "2026-12-01-keyless-daily-usage.sql"]) {
        psqlFile(f);
      }
      const { keylessDailyIpHash } = await import("@/lib/api/keyless-callers");
      const { utcDay } = await import("@/lib/api/keyless-week");
      process.env.KEYLESS_DAILY_X402 = "1";
      try {
        const ip = "203.0.113.77";
        const hash = await keylessDailyIpHash(ip);
        await db.execute(
          sql`INSERT INTO keyless_daily_usage (ip_hash, day, count) VALUES (${`check:${hash}`}, ${utcDay()}::date, 1000)
              ON CONFLICT (ip_hash, day) DO UPDATE SET count = 1000`,
        );
        const noVerdict = await check("https://past-limit-unknown.example/x", UA_OTHER, { ip });
        assert.equal(noVerdict.status, 200, noVerdict.text.slice(0, 300));
        assert.match(noVerdict.text, /get_key_url/, "上限の先の記録なしの 200（daily の枝）");
        const verdict = await check(String(listed.canonical_url), UA_OTHER, { ip });
        assert.ok(verdict.status === 402 || verdict.status === 429, `${verdict.status} ${verdict.text.slice(0, 200)}`);
        const got = (await table()).filter((x) => x.host === "past-limit-unknown.example" || x.host === "listed-seller.example");
        assert.deepEqual(got, [
          { day: today, host: "listed-seller.example", caller_kind: "keyed", count: 1 },
          { day: today, host: "listed-seller.example", caller_kind: "other", count: 1 },
          { day: today, host: "past-limit-unknown.example", caller_kind: "other", count: 1 },
        ], "402/429 は listed-seller.example を増やさない");
      } finally {
        delete process.env.KEYLESS_DAILY_X402;
      }
    });

    await t.test("TS の host の規則（hostLookupHostOf）と censusHostSql が同じ結果", async () => {
      const inputs = [
        "https://API.Example.com/v1/x?q=1#f",
        "https://api.example.com:8443/a",
        "https://api.example.com./x",
        "https://user:pw@api.example.com/x",
        "https://例え.jp/x",
        "https://[::1]:8080/x",
        "https://api.example.com",
        "https://1.2.3.4/x",
        "https://sub.Shop.example:443/route/",
      ];
      for (const u of inputs) {
        const rk = normalizeResourceKey(u);
        const fromSql = rows(await db.execute(sql`SELECT ${censusHostSql(sql`${rk}::text`)} AS h`))[0]?.h;
        assert.equal(hostLookupHostOf(u), fromSql, u);
      }
    });
  });
}
