// 2026-12-14（自社の見張り）: 見張り（surface canary）は resources/{id}/decision を 1 回に 100 回ほど呼び、鍵なしの日の無料枠
// （当時は 100/IP/UTC 日、2026-12-28 から 1,000）で止まる。見張りは鍵付きでだけ外れ、User-Agent や自社の Referer を名乗っただけでは外れないことを確かめる。
// Run: TEST_DATABASE_URL=postgresql://localhost/<使い捨て> npx tsx --test --test-force-exit --test-concurrency=1 tests/surface-canary-monitor-key-1214.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { keylessVerdictDeps, WITH_VERDICT_URL } from "./helpers/keyless-verdict-deps";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("keyless daily scope (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.DECISION_KEYLESS_READ = "1";
  process.env.API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? "keyless-daily-scope-pepper";
  process.env.MCP_ENABLED = "true";
  const BASE_PAYTO = "0x1111111111111111111111111111111111111111";
  const CDP_TEST_SECRET = "gwrAzv+S9djcR8qZOUYBHU2R899xB4LyjHEnyHjtWxhGheBgssJP6A3GwOglg5js82tCuMVU9L6sKxgJ1I0RQw==";

  function railsOn() {
    process.env.KEYLESS_DAILY_X402 = "1";
    process.env.PAID_CHECK_BASE_PAYTO = BASE_PAYTO;
    process.env.CDP_API_KEY_ID = "test-key-id";
    process.env.CDP_API_KEY_SECRET = CDP_TEST_SECRET;
  }
  async function db() {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    return { db: getDb()!, sql };
  }
  async function reset() {
    // 判定のある問い（上限の先で答えを先に引く版でも 402 になる問い）にする。
    const { setMcpDepsForTest } = await import("@/lib/mcp/deps");
    const { __setCheckSellerCacheForTests } = await import("@/lib/api/check-seller-cache");
    setMcpDepsForTest(keylessVerdictDeps());
    __setCheckSellerCacheForTests(((fn: () => Promise<unknown>) => async () => fn()) as never);
    const { db: d, sql } = await db();
    await d.execute(sql`TRUNCATE keyless_daily_usage, x402_overage_payments, ip_rate_limits, client_usage_daily`);
  }
  async function burnFree(ip: string, n = 1000) {
    const { db: d, sql } = await db();
    const { keylessDailyIpHash } = await import("@/lib/api/keyless-callers");
    const { utcDay } = await import("@/lib/api/keyless-week");
    const { keylessDailyRowId } = await import("@/lib/keyless-daily/usage");
    const hash = keylessDailyRowId((await keylessDailyIpHash(ip))!, "check");
    await d.execute(sql`INSERT INTO keyless_daily_usage (ip_hash, day, count) VALUES (${hash}, ${utcDay()}::date, ${n})
        ON CONFLICT (ip_hash, day) DO UPDATE SET count = ${n}`);
  }
  const decisionReq = (ip: string, headers: Record<string, string> = {}) =>
    new NextRequest(`https://vet402.com/api/v1/decision?url=${encodeURIComponent(WITH_VERDICT_URL)}`, { headers: { "x-real-ip": ip, ...headers } });
  test("#6 自社の見張り: 鍵付き（canary の名乗り）は 1,001 回目でも止まらず、名乗りを偽っただけは止まる", async () => {
    await reset();
    railsOn();
    const { createApiKey } = await import("@/lib/db/api-keys");
    const { GET: decisionGET } = await import("@/app/api/v1/decision/route");
    const { canaryApiHeaders } = await import("@/lib/surface-canary/api-auth");
    const key = await createApiKey({ plan: "free", name: "surface-canary" });
    const ip = "198.51.100.106";
    await burnFree(ip);
    const ua = { "user-agent": "vet402-surface-consistency-canary" };
    const keyed = canaryApiHeaders("https://vet402.com/api/v1/decision?url=x", "https://vet402.com", key.key);
    assert.equal(keyed.authorization, `Bearer ${key.key}`);
    const ok = await decisionGET(decisionReq(ip, { ...ua, ...keyed }));
    assert.equal(ok.status, 200, "the canary with its key is not stopped");
    const spoof = await decisionGET(decisionReq(ip, ua));
    assert.equal(spoof.status, 402, "the canary User-Agent alone is capped");
    const spoofCheck = await decisionGET(decisionReq(ip, { "user-agent": "vet402-skill-live", referer: "https://vet402.com/", "sec-fetch-site": "same-origin" }));
    assert.equal(spoofCheck.status, 402, "own-site Referer and a self-monitor UA are capped");
    assert.deepEqual(canaryApiHeaders("https://seller.example/x", "https://vet402.com", key.key), {}, "the key goes to vet402 only");
    assert.deepEqual(canaryApiHeaders("https://vet402.com/api/v1/resolve?q=x", "https://vet402.com", ""), {}, "no key, no header");
    console.log(`#6 monitor keyed=${ok.status} ua-only=${spoof.status} referer+ua=${spoofCheck.status}`);
  });

}

// 鍵が見張りの実行に本当に渡ることを、DB なしで確かめる。presign は数えないので、presign の測りは鍵を送らない。
test("canary は VET402_MONITOR_API_KEY を vet402 の /api/v1/ にだけ付け、presign の測りは鍵を送らない", async () => {
  const { readFileSync } = await import("node:fs");
  const canary = readFileSync("scripts/surface-consistency-canary.ts", "utf8");
  assert.match(canary, /canaryApiHeaders\(url, BASE, monitorApiKey\(\)\)/);
  const probe = readFileSync("scripts/presign-latency-probe.ts", "utf8");
  assert.doesNotMatch(probe, /VET402_MONITOR_API_KEY|canaryApiHeaders|authorization/i);
  const wf = readFileSync(".github/workflows/surface-canary.yml", "utf8");
  assert.match(wf, /VET402_MONITOR_API_KEY: \$\{\{ secrets\.VET402_MONITOR_API_KEY \}\}/);
});
