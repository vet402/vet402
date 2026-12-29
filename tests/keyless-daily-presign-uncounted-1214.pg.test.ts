// 2026-12-14（特命A）: presign は鍵なしの日の無料枠で数えず、課金もしない（main と同じ）。
// 1) 同じ IP の count が 1,000 のときも、1,001 回目以降の POST /api/v1/check/presign は 200 で、count は 1,000 のまま。
// 2) SDK の vet402BeforePaymentHook（packages/sdk/src）を本物の presign の route に向けると、使い切った IP でも
//    BLOCK の売り手と payTo の不一致で止まる（abort）。presign が 402 を返すと、既定の onLookupError "allow" では署名に進んでしまう。
// Run: TEST_DATABASE_URL=postgresql://localhost/<使い捨て> npx tsx --test --test-force-exit --test-concurrency=1 tests/keyless-daily-presign-uncounted-1214.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("presign uncounted (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.KEYLESS_DAILY_X402 = "1";
  process.env.PAID_CHECK_BASE_PAYTO = "0x1111111111111111111111111111111111111111";
  process.env.CDP_API_KEY_ID = "test-key-id";
  process.env.CDP_API_KEY_SECRET = "gwrAzv+S9djcR8qZOUYBHU2R899xB4LyjHEnyHjtWxhGheBgssJP6A3GwOglg5js82tCuMVU9L6sKxgJ1I0RQw==";

  const URL_OK = "https://1gateway.dev/v1/news/brief";
  const URL_BLOCK = "https://blocked-seller.example/v1/x";
  const PAY_TO = "0x6246eee0355dd7a93c888fe59e1151388a0cc5a1";
  const ARB_USDC = "0xaf88d065e77c8cc2239327c5edb3a432268e5831";
  const challenge = (url: string) => ({
    x402Version: 2,
    resource: { url, mimeType: "application/json" },
    accepts: [
      { scheme: "exact", network: "eip155:42161", amount: "7000", asset: ARB_USDC, payTo: PAY_TO },
      { scheme: "exact", network: "eip155:42161", amount: "7000", asset: ARB_USDC, payTo: "0x000000000000000000000000000000000000dead" },
    ],
  });
  const VERIFIED = {
    purchase_id: "eip155:42161:0xabc",
    pay_to: PAY_TO,
    asset: ARB_USDC,
    amount: "7000",
    decimals: 6,
    network: "eip155:42161",
    scheme: "exact",
    protocol: "x402",
    verified_at: "2026-12-13T06:01:44.136Z",
  };

  function mcpDeps() {
    return {
      now: () => new Date("2026-12-14T00:00:00.000Z"),
      resolve: async (q: string) =>
        q.startsWith(URL_BLOCK)
          ? { resource: { observatory_id: "00000000-0000-0000-0000-0000000000b1", canonical_url: URL_BLOCK, method: "GET" }, endpoints: [] }
          : { resource: { observatory_id: "00000000-0000-0000-0000-0000000000a1", canonical_url: URL_OK, method: "GET" }, endpoints: [] },
      decide: async ({ observatoryId: id }: { observatoryId: string }) => ({
        recommendation: id.endsWith("b1") ? "BLOCK" : "ALLOW",
        reason_codes: id.endsWith("b1") ? ["l1_paid_not_delivered"] : ["l0_pass", "l1_delivered"],
        reasons: [],
        facts: { l0: { status: "pass" }, l1: { n_attempts: 1, n_delivered: 1, n_settled: 1, last_attempt_at: null }, l2: { status: "undeclared" }, payees: [`eip155:42161:${PAY_TO}`] },
        verified_terms: VERIFIED,
        verified_pay_to_by_network: [{ network: "eip155:42161", pay_to: PAY_TO, purchase_id: VERIFIED.purchase_id, verified_at: VERIFIED.verified_at }],
        scoredAt: "2026-12-14T00:00:00.000Z",
        freshness: { l0: null, l1: null, l2: null },
        spending_halted: false,
        evidence_age: null,
        rules_version: "2026-12-12.3",
      }),
      l1Purchases: async () => [],
      sellerPage: {},
      hostExtras: async () => ({}),
    } as never;
  }

  test("presign は数えない: count 1,000 の IP でも 1,001 回目以降は 200、SDK の hook は BLOCK と payTo の不一致で止まる", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { setMcpDepsForTest } = await import("@/lib/mcp/deps");
    const { __setCheckSellerCacheForTests } = await import("@/lib/api/check-seller-cache");
    const { POST: presignPOST } = await import("@/app/api/v1/check/presign/route");
    const { keylessDailyIpHash } = await import("@/lib/api/keyless-callers");
    const { utcDay } = await import("@/lib/api/keyless-week");
    const { readKeylessDailyCount } = await import("@/lib/keyless-daily/usage");
    const { vet402BeforePaymentHook } = await import("../packages/sdk/src/before-payment");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE keyless_daily_usage, x402_overage_payments, ip_rate_limits, client_usage_daily`);
    setMcpDepsForTest(mcpDeps());
    __setCheckSellerCacheForTests(((fn: () => Promise<unknown>) => async () => fn()) as never);
    const ip = "198.51.100.150";
    const hash = (await keylessDailyIpHash(ip))!;
    await db.execute(sql`INSERT INTO keyless_daily_usage (ip_hash, day, count) VALUES (${`check:${hash}`}, ${utcDay()}::date, 1000)`);
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 5; i++) {
        const res = await presignPOST(
          new NextRequest("https://vet402.com/api/v1/check/presign", {
            method: "POST",
            headers: { "content-type": "application/json", "x-real-ip": ip },
            body: JSON.stringify(challenge(URL_OK)),
          }),
        );
        statuses.push(res.status);
      }
      assert.deepEqual(statuses, [200, 200, 200, 200, 200], "presign past the daily count still answers");
      assert.equal(await readKeylessDailyCount(hash, "check"), 1000, "presign is not counted");

      const routeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
        assert.equal(url.pathname, "/api/v1/check/presign");
        const headers = new Headers(init?.headers);
        headers.set("x-real-ip", ip);
        return presignPOST(new NextRequest(url, { method: "POST", headers, body: init?.body as string }));
      }) as typeof fetch;
      const hook = vet402BeforePaymentHook({ apiBase: "https://vet402.com/api/v1", fetch: routeFetch });
      const block = await hook({ paymentRequired: challenge(URL_BLOCK), selectedRequirements: { payTo: PAY_TO } });
      assert.equal(block?.abort, true, "BLOCK seller aborts");
      assert.match(block!.reason, /BLOCK/);
      const mismatch = await hook({ paymentRequired: challenge(URL_OK), selectedRequirements: { payTo: "0x000000000000000000000000000000000000dead" } });
      assert.equal(mismatch?.abort, true, "payTo mismatch aborts");
      assert.match(mismatch!.reason, /payee_mismatch/);
      const ok = await hook({ paymentRequired: challenge(URL_OK), selectedRequirements: { payTo: PAY_TO } });
      assert.equal(ok, undefined, "the verified payTo signs");
      assert.equal(await readKeylessDailyCount(hash, "check"), 1000, "the hook's presign calls are not counted either");
      console.log(`#16 presign at count 1000: ${statuses.join(",")} count=${await readKeylessDailyCount(hash, "check")} hook block=${block?.abort} mismatch=${mismatch?.abort} (${mismatch?.reason.match(/\(([a-z_]+)\)/)?.[1]}) verified=${ok === undefined ? "sign" : "abort"}`);
    } finally {
      setMcpDepsForTest(null);
      __setCheckSellerCacheForTests(null);
    }
  });
}
