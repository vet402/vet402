// 鍵つきの GET /api/v1/check と GET /api/v1/decision?url= を decision_usage_daily に足す（2026-12-03）。
// /check は課金（api_usage）を増やさない。/decision?url= は 2026-12-05 から 200 で月の枠を 1 単位引き、200 でなければ戻す。
// 鍵なし・無効な鍵・429・402・400・network の無い 200 は decision_usage_daily を増やさない。
// resources の decision は今までどおり、新鮮な 200 だけを同じ表に足す（replay は足さない）。
//
// Run: TEST_DATABASE_URL=postgres:///vouch_test \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/keyed-check-usage.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("keyed check usage (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("keyed /check and /decision?url= increment decision_usage_daily for a fresh Celo verdict", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const { setAfterResponseSchedulerForTest } = await import("@/lib/util/after-response");
    const { createAccountWithApiKey } = await import("@/lib/db/accounts");
    const { syncCatalog } = await import("@/lib/observatory/catalog-sync");
    const { parseCatalogItem } = await import("@/lib/observatory/catalog-source");
    const { decisionCache } = await import("@/lib/decision/cache");
    const { GET: checkGET } = await import("@/app/api/v1/check/route");
    const { GET: decisionUrlGET } = await import("@/app/api/v1/decision/route");
    const { GET: resourceDecisionGET } = await import("@/app/api/v1/resources/[resourceId]/decision/route");
    const { NextRequest } = await import("next/server");
    const { sql } = await import("drizzle-orm");
    const { keylessDailyIpHash } = await import("@/lib/api/keyless-callers");
    const { utcDay } = await import("@/lib/api/keyless-week");

    const db = getDb()!;
    const rows = (raw: unknown) =>
      [...((Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[])];

    for (const file of ["2026-10-26-decision-usage-chain.sql", "2026-12-01-keyless-daily-usage.sql"]) {
      execFileSync("psql", [TEST_DB, "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql", file)], {
        stdio: "pipe",
      });
    }
    assert.ok(readFileSync(join(process.cwd(), "scripts/sql/2026-10-26-decision-usage-chain.sql"), "utf8").includes("decision_usage_daily"));

    const pending: Array<() => Promise<void>> = [];
    setAfterResponseSchedulerForTest((task) => pending.push(task));
    const prevDaily = process.env.KEYLESS_DAILY_X402;
    const prevPayTo = process.env.PAID_CHECK_BASE_PAYTO;
    const prevPepper = process.env.API_KEY_PEPPER;
    delete process.env.KEYLESS_DAILY_X402;
    process.env.API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? "keyed-check-usage-pepper";
    process.env.PROXY_HEADER_SOURCE = "generic";
    t.after(() => {
      setAfterResponseSchedulerForTest(null);
      decisionCache.clear();
      if (prevDaily === undefined) delete process.env.KEYLESS_DAILY_X402;
      else process.env.KEYLESS_DAILY_X402 = prevDaily;
      if (prevPayTo === undefined) delete process.env.PAID_CHECK_BASE_PAYTO;
      else process.env.PAID_CHECK_BASE_PAYTO = prevPayTo;
      if (prevPepper === undefined) delete process.env.API_KEY_PEPPER;
      else process.env.API_KEY_PEPPER = prevPepper;
    });
    const drain = async () => {
      while (pending.length) await pending.shift()!();
    };

    const CELO_URL = "https://keyed-check-celo.example/api";
    const BASE_ACCEPT = {
      amount: "1000",
      asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      network: "eip155:8453",
      payTo: "0x" + "22".repeat(20),
    };
    const CELO_ACCEPT = { amount: "1000", asset: "0x" + "ce".repeat(20), network: "eip155:42220", payTo: "0x" + "11".repeat(20) };
    const accepts = [BASE_ACCEPT, CELO_ACCEPT];
    await db.execute(sql`TRUNCATE client_usage_daily, decision_usage_daily, decision_usage_monthly_published, ip_rate_limits, x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events, x402_resource_aliases`);
    await syncCatalog({
      fetchResult: {
        items: [parseCatalogItem({ resource: CELO_URL, accepts, extensions: { bazaar: { info: { input: { method: "GET" } } } } })],
        totalCount: 1,
        fetchedCount: 1,
        complete: true,
      },
      today: "2026-12-03",
    });
    const listed = rows(await db.execute(sql`SELECT id::text AS id, resource_id, canonical_url, network FROM x402_endpoints WHERE resource_url = ${CELO_URL}`));
    const celo = listed[0];
    assert.ok(celo, "celo listing was synced");
    assert.equal(String(celo.network), "eip155:8453", "catalog primary accept is Base (production-like)");
    const url = String(celo.canonical_url);
    const obs = String(celo.id);
    const resourceId = String(celo.resource_id);
    const scoredAt = "2026-12-03T00:00:00.000Z";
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
      verified_terms: {
        purchase_id: "celo-p1",
        pay_to: CELO_ACCEPT.payTo,
        asset: CELO_ACCEPT.asset,
        amount: CELO_ACCEPT.amount,
        decimals: 6,
        network: "eip155:42220",
        scheme: "exact",
        protocol: "x402",
        verified_at: scoredAt,
      },
      verified_pay_to_by_network: [{ network: "eip155:42220", pay_to: CELO_ACCEPT.payTo, purchase_id: "celo-p1", verified_at: scoredAt }],
      refunds: null,
      alternatives: [],
    };
    for (const halt of [0, 1]) {
      decisionCache.set(`${obs}|payer|-|0|0|${halt}`, { result: result as never, expiresAt: Date.now() + 60_000 });
      decisionCache.set(`${obs}|payer|-|0|0|noscore|${halt}`, { result: result as never, expiresAt: Date.now() + 60_000 });
    }

    const key = (await createAccountWithApiKey({ email: `keyed-check-usage-${randomUUID()}@example.com`, keyName: "keyed-check-usage" })).apiKey;
    const accountId = String(rows(await db.execute(sql`SELECT user_id::text AS id FROM api_keys WHERE id = ${key.id}::uuid`))[0]?.id);
    const today = new Date().toISOString().slice(0, 10);
    let ipSeq = 80;
    const nextIp = () => `198.51.100.${++ipSeq}`;
    const usageFor = async (keyId: string) =>
      rows(
        await db.execute(sql`
          SELECT day::text AS day, chain, count::int AS count
          FROM decision_usage_daily
          WHERE api_key_id = ${keyId}::uuid
          ORDER BY chain
        `),
      );
    const billed = async (keyId: string) =>
      Number(
        rows(await db.execute(sql`SELECT coalesce(sum(count), 0)::int AS n FROM api_usage WHERE api_key_id = ${keyId}::uuid`))[0]?.n ?? 0,
      );
    const quotaUsed = async (keyId: string) =>
      Number(
        rows(
          await db.execute(sql`
            SELECT coalesce(sum(o.count), 0)::int AS n FROM owner_usage o JOIN api_keys k ON o.user_id = coalesce(k.user_id, k.id) WHERE k.id = ${keyId}::uuid`),
        )[0]?.n ?? 0,
      );
    const clientChecks = async () =>
      Number(
        rows(await db.execute(sql`SELECT coalesce(sum(count), 0)::int AS n FROM client_usage_daily WHERE route = 'rest:check'`))[0]?.n ?? 0,
      );

    const call = async (path: "check" | "decision", extra: Record<string, string> = {}, rawUrl = url) => {
      const headers: Record<string, string> = { "x-forwarded-for": nextIp(), "user-agent": "curl/8.0.0", ...extra };
      const target =
        path === "check"
          ? `http://localhost/api/v1/check?url=${encodeURIComponent(rawUrl)}`
          : `http://localhost/api/v1/decision?url=${encodeURIComponent(rawUrl)}`;
      const res = path === "check" ? await checkGET(new NextRequest(target, { headers })) : await decisionUrlGET(new NextRequest(target, { headers }));
      const body = await res.json().catch(() => null);
      return { status: res.status, body, headers: res.headers };
    };

    assert.deepEqual(await usageFor(key.id), []);
    assert.equal(await billed(key.id), 0);

    const keyedCheck = await call("check", { authorization: `Bearer ${key.key}` });
    await drain();
    assert.equal(keyedCheck.status, 200, JSON.stringify(keyedCheck.body).slice(0, 400));
    assert.equal(keyedCheck.body?.recommendation, "ALLOW");
    assert.equal(keyedCheck.body?.not_in_catalog, false);
    assert.deepEqual(await usageFor(key.id), [{ day: today, chain: "eip155:42220", count: 1 }]);
    assert.equal(await billed(key.id), 0, "keyed /check does not bill api_usage");
    assert.equal(await clientChecks(), 0, "a keyed /check is not a keyless client_usage row");

    const keyedCheckCached = await call("check", { authorization: `Bearer ${key.key}` });
    await drain();
    assert.equal(keyedCheckCached.status, 200, JSON.stringify(keyedCheckCached.body).slice(0, 400));
    assert.equal(keyedCheckCached.body?.verified_terms?.network, "eip155:42220");
    assert.deepEqual(await usageFor(key.id), [{ day: today, chain: "eip155:42220", count: 2 }], "cache hit keeps Celo chain");

    const keyless = await call("check");
    await drain();
    assert.equal(keyless.status, 200, JSON.stringify(keyless.body).slice(0, 400));
    assert.deepEqual(await usageFor(key.id), [{ day: today, chain: "eip155:42220", count: 2 }]);
    assert.equal(await clientChecks(), 1);

    const keyedDecision = await call("decision", { authorization: `Bearer ${key.key}` });
    await drain();
    assert.equal(keyedDecision.status, 200, JSON.stringify(keyedDecision.body).slice(0, 400));
    assert.equal(keyedDecision.body?.recommendation, "ALLOW");
    assert.deepEqual(await usageFor(key.id), [{ day: today, chain: "eip155:42220", count: 3 }]);
    assert.equal(await billed(key.id), 1, "keyed /decision?url= draws one unit from the monthly quota (2026-12-05)");
    assert.equal(keyedDecision.headers.get("x-ratelimit-limit"), "3000");
    assert.equal(keyedDecision.headers.get("x-ratelimit-used"), "1");

    const invalid = await call("check", { authorization: "Bearer vouch_live_not_a_real_key" });
    await drain();
    assert.equal(invalid.status, 200, JSON.stringify(invalid.body).slice(0, 400));
    assert.deepEqual(await usageFor(key.id), [{ day: today, chain: "eip155:42220", count: 3 }]);

    const badUrl = await call("check", { authorization: `Bearer ${key.key}` }, "http://insecure.example/x");
    await drain();
    assert.equal(badUrl.status, 400);
    assert.deepEqual(await usageFor(key.id), [{ day: today, chain: "eip155:42220", count: 3 }]);

    const badDecision = await call("decision", { authorization: `Bearer ${key.key}` }, "http://insecure.example/x");
    await drain();
    assert.equal(badDecision.status, 400);
    assert.equal(await billed(key.id), 1, "a keyed /decision?url= that is not 200 gives its unit back");

    const missing = await call("check", { authorization: `Bearer ${key.key}` }, "https://keyed-check-missing.example/nope");
    await drain();
    assert.equal(missing.status, 200, JSON.stringify(missing.body).slice(0, 400));
    assert.equal(missing.body?.not_in_catalog, true);
    assert.deepEqual(await usageFor(key.id), [{ day: today, chain: "eip155:42220", count: 3 }]);

    await db.execute(sql`
      INSERT INTO ip_rate_limits (bucket_key, count, reset_at)
      VALUES ('resolve:203.0.113.90', 60, now() + interval '1 minute')
      ON CONFLICT (bucket_key) DO UPDATE SET count = 60, reset_at = now() + interval '1 minute'
    `);
    const limited = await call("check", { authorization: `Bearer ${key.key}`, "x-forwarded-for": "203.0.113.90" });
    await drain();
    assert.equal(limited.status, 429);
    assert.deepEqual(await usageFor(key.id), [{ day: today, chain: "eip155:42220", count: 3 }]);

    process.env.KEYLESS_DAILY_X402 = "1";
    process.env.PAID_CHECK_BASE_PAYTO = "0x1111111111111111111111111111111111111111";
    const overIp = "203.0.113.91";
    const overHash = await keylessDailyIpHash(overIp);
    await db.execute(sql`
      INSERT INTO keyless_daily_usage (ip_hash, day, count)
      VALUES (${`check:${overHash}`}, ${utcDay()}::date, 1000)
      ON CONFLICT (ip_hash, day) DO UPDATE SET count = 1000
    `);
    const over = await call("decision", { "x-forwarded-for": overIp });
    await drain();
    const keyedOver = await call("decision", { "x-forwarded-for": overIp, authorization: `Bearer ${key.key}` });
    await drain();
    assert.equal(keyedOver.status, 200, "a key lifts the daily cap: " + JSON.stringify(keyedOver.body).slice(0, 300));
    assert.equal(await billed(key.id), 2, "past the daily cap the keyed call is counted for the key");
    // 2026-12-28: 口座の 1 日 1,000 回の内なので、月の枠（owner_usage）は動かない。
    assert.equal(await quotaUsed(key.id), 1, "a free daily decision leaves the monthly quota");
    assert.equal(keyedOver.headers.get("X-RateLimit-Used"), "1");
    delete process.env.KEYLESS_DAILY_X402;
    if (prevPayTo === undefined) delete process.env.PAID_CHECK_BASE_PAYTO;
    else process.env.PAID_CHECK_BASE_PAYTO = prevPayTo;
    assert.equal(over.status, 402, JSON.stringify(over.body).slice(0, 300));
    assert.deepEqual(await usageFor(key.id), [{ day: today, chain: "eip155:42220", count: 4 }]);

    const resource = async (extra: Record<string, string> = {}) => {
      const headers: Record<string, string> = { "x-forwarded-for": nextIp(), "user-agent": "curl/8.0.0", ...extra };
      const res = await resourceDecisionGET(
        new NextRequest(`http://localhost/api/v1/resources/${resourceId}/decision?role=payer`, { headers }),
        { params: Promise.resolve({ resourceId }) },
      );
      const body = await res.json().catch(() => null);
      return { status: res.status, body, headers: res.headers };
    };
    const keyedResource = await resource({ authorization: `Bearer ${key.key}`, "idempotency-key": "keyed-check-usage-replay" });
    await drain();
    assert.equal(keyedResource.status, 200, JSON.stringify(keyedResource.body).slice(0, 400));
    assert.deepEqual(await usageFor(key.id), [
      { day: today, chain: "eip155:42220", count: 4 },
      { day: today, chain: "eip155:8453", count: 1 },
    ]);
    assert.equal(await billed(key.id), 3, "resources decision still bills api_usage");
    const replay = await resource({ authorization: `Bearer ${key.key}`, "idempotency-key": "keyed-check-usage-replay" });
    await drain();
    assert.equal(replay.status, 200);
    assert.equal(replay.headers.get("Idempotent-Replay"), "true");
    assert.deepEqual(await usageFor(key.id), [
      { day: today, chain: "eip155:42220", count: 4 },
      { day: today, chain: "eip155:8453", count: 1 },
    ]);
    // 2026-12-28: resources/{id}/decision も decision?url= と同じ、口座の 1 日の枠を先に使う。再送は枠を戻す。
    // 再送の戻しは応答の後に走る。回数が 3 に戻り、月の枠も戻る（2）まで待ってから比べる。
    const settled = async (ok: () => Promise<boolean>) => {
      for (let i = 0; i < 100 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 20));
    };
    await settled(async () => (await billed(key.id)) === 3 && (await quotaUsed(key.id)) === 2);
    const quotaBefore = await quotaUsed(key.id);
    assert.equal(quotaBefore, 2);
    process.env.KEYLESS_DAILY_X402 = "1";
    const freeResource = await resource({ authorization: `Bearer ${key.key}`, "idempotency-key": "keyed-check-usage-replay" });
    await drain();
    assert.equal(freeResource.headers.get("Idempotent-Replay"), "true");
    const freeResourceNew = await resource({ authorization: `Bearer ${key.key}` });
    await drain();
    delete process.env.KEYLESS_DAILY_X402;
    assert.equal(freeResourceNew.status, 200);
    await settled(async () => (await billed(key.id)) === 4);
    assert.equal(await quotaUsed(key.id), quotaBefore, "a free daily resource decision leaves the monthly quota");
    assert.equal(await billed(key.id), 4, "it is still counted for the key");
    const dailyRow = rows(await db.execute(sql`SELECT count::int AS n FROM keyless_daily_usage WHERE ip_hash = ${`account:${createHash("sha256").update(accountId).digest("hex")}`}`))[0];
    assert.equal(Number(dailyRow?.n), 2, "decision?url= and resources/{id}/decision share one count, and the replay gave its call back");
    assert.deepEqual((await usageFor(key.id)).at(-1), { day: today, chain: "eip155:8453", count: 2 }, "decision_usage_daily counts the free daily call");
    const keylessResource = await resource();
    await drain();
    assert.equal(keylessResource.status, 200);
    assert.deepEqual(await usageFor(key.id), [
      { day: today, chain: "eip155:42220", count: 4 },
      { day: today, chain: "eip155:8453", count: 2 },
    ]);
  });
}
