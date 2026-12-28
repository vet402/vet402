// 2026-12-14（特命A）: @vet402/sdk の README どおりの呼び方（resolve → getDecision）を鍵なしで 100 組呼んでも、
// 100 組目まで 200。resolve は日の枠で数えないので、101 組目の getDecision（resources/{id}/decision）で初めて 402。
// SDK は packages/sdk/src をそのまま使い、fetch だけを本物のルートへ渡す（外へ出ない）。
// Run: TEST_DATABASE_URL=postgresql://localhost/<使い捨て> npx tsx --test --test-force-exit --test-concurrency=1 tests/keyless-daily-sdk-pairs-1214.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("keyless daily sdk pairs (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.DECISION_KEYLESS_READ = "1";
  process.env.KEYLESS_DAILY_X402 = "1";
  process.env.PAID_CHECK_BASE_PAYTO = "0x1111111111111111111111111111111111111111";
  process.env.CDP_API_KEY_ID = "test-key-id";
  process.env.CDP_API_KEY_SECRET = "gwrAzv+S9djcR8qZOUYBHU2R899xB4LyjHEnyHjtWxhGheBgssJP6A3GwOglg5js82tCuMVU9L6sKxgJ1I0RQw==";

  test("SDK の resolve → getDecision を 100 組: 100 組目まで 200、101 組目の getDecision で 402", async () => {
    const { syncCatalog } = await import("@/lib/observatory/catalog-sync");
    const { parseCatalogItem } = await import("@/lib/observatory/catalog-source");
    const { getDb } = await import("@/lib/db/client");
    const { decisionCache } = await import("@/lib/decision/cache");
    const { GET: resolveGET } = await import("@/app/api/v1/resolve/route");
    const { GET: decisionGET } = await import("@/app/api/v1/resources/[resourceId]/decision/route");
    const { createVouchClient, VouchApiError } = await import("../packages/sdk/src/index");
    const { readKeylessDailyCount } = await import("@/lib/keyless-daily/usage");
    const { keylessDailyIpHash } = await import("@/lib/api/keyless-callers");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    const rows = (raw: unknown) => (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];

    await db.execute(
      sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events, x402_resource_aliases, ip_rate_limits, keyless_daily_usage, x402_overage_payments, client_usage_daily`,
    );
    const sellerUrl = "https://sdk-pairs.example/v1/search";
    const accepts = [{ amount: "10000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", network: "eip155:8453", payTo: "0x" + "22".repeat(20) }];
    const items = [parseCatalogItem({ resource: sellerUrl, accepts })];
    await syncCatalog({ fetchResult: { items, totalCount: 1, fetchedCount: 1, complete: true }, today: "2026-12-14" });
    const obsId = String(rows(await db.execute(sql`SELECT id::text AS id FROM x402_endpoints WHERE canonical_url = ${sellerUrl}`))[0].id);
    const seed = () => {
      const result = { recommendation: "ALLOW", reason_codes: ["l0_pass"], facts: {}, evidence: [], rules_version: "test", degraded: false } as never;
      decisionCache.set(`${obsId}|payer|-|0|0|0`, { result, expiresAt: Date.now() + 60_000 });
      decisionCache.set(`${obsId}|payer|-|0|0|noscore|0`, { result, expiresAt: Date.now() + 60_000 });
    };

    const ip = "198.51.100.140";
    const seen: Array<{ path: string; status: number }> = [];
    // SDK の fetch を本物のルートへ。同じ IP から来たことにする。
    const routeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      const headers = new Headers(init?.headers);
      headers.set("x-real-ip", ip);
      const req = new NextRequest(url, { method: init?.method ?? "GET", headers });
      let res: Response;
      const m = url.pathname.match(/^\/api\/v1\/resources\/([^/]+)\/decision$/);
      if (url.pathname === "/api/v1/resolve") res = await resolveGET(req);
      else if (m) {
        seed();
        res = await decisionGET(req, { params: Promise.resolve({ resourceId: decodeURIComponent(m[1]) }) });
      } else throw new Error(`unexpected SDK call ${url.pathname}`);
      seen.push({ path: url.pathname.startsWith("/api/v1/resolve") ? "resolve" : "decision", status: res.status });
      return res;
    }) as typeof fetch;
    const vouch = createVouchClient({ apiUrl: "https://vet402.com/api/v1", fetch: routeFetch });

    // 2026-12-28: check と decision の枠は 1,000 回。先の 900 回は行に直に入れ、901〜1,000 組目を本物の口で通す。
    const hash = (await keylessDailyIpHash(ip))!;
    await db.execute(sql`INSERT INTO keyless_daily_usage (ip_hash, day, count) VALUES (${`check:${hash}`}, (now() AT TIME ZONE 'UTC')::date, 900)`);
    for (let i = 1; i <= 100; i++) {
      // 分あたりの枠（IP ごと）は日の枠と別。日の枠だけを見るために分の桶を消す。
      if (i % 20 === 1) await db.execute(sql`TRUNCATE ip_rate_limits`);
      const found = await vouch.resolve(sellerUrl);
      const rid = found.resource?.resource_id;
      assert.ok(rid, `pair ${i}: resolve finds the listing`);
      const d = await vouch.getDecision(rid, { role: "payer" });
      assert.equal(d.recommendation, "ALLOW", `pair ${i}: decision answers`);
    }
    assert.ok(seen.every((s) => s.status === 200), "pairs 1-100: every call 200");
    assert.equal(await readKeylessDailyCount(hash, "check"), 1000, "only the 100 decisions are counted");

    await db.execute(sql`TRUNCATE ip_rate_limits`);
    const found = await vouch.resolve(sellerUrl);
    assert.equal(seen.at(-1)!.status, 200, "pair 101: resolve still 200");
    let err: unknown;
    try {
      await vouch.getDecision(found.resource!.resource_id!, { role: "payer" });
    } catch (e) {
      err = e;
    }
    assert.ok(err instanceof VouchApiError, "pair 101: getDecision throws");
    assert.equal((err as InstanceType<typeof VouchApiError>).status, 402);
    assert.equal((err as InstanceType<typeof VouchApiError>).code, "keyless_daily_limit");
    const r = seen.filter((s) => s.path === "resolve").length;
    const dc = seen.filter((s) => s.path === "decision").length;
    console.log(`#12 sdk pairs: 100 pairs all 200 (resolve=${r - 1} decision=${dc - 1}) then pair 101 resolve=200 decision=${(err as InstanceType<typeof VouchApiError>).status} ${(err as InstanceType<typeof VouchApiError>).code}`);
  });
}
