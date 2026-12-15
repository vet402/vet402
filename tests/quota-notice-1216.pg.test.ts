// 無料の鍵の月の枠: 80% の通知は 1 回だけ・self には出さない・100% の 429 に Pro の欄（2026-12-16）。
// TEST_DATABASE_URL required — run via npm run test:db.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("quota notice DB (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  async function seed(ownerRelation: "self" | "external", count: number) {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { createApiKey } = await import("@/lib/db/api-keys");
    const { currentUsagePeriod } = await import("@/lib/api/rate-limit");
    const db = getDb()!;
    const userId = randomUUID();
    await db.execute(sql`
      INSERT INTO accounts (id, email, plan)
      VALUES (${userId}::uuid, ${`quota-notice-${userId.slice(0, 8)}@example.com`}, 'free')
    `);
    const key = await createApiKey({ userId, plan: "free", ownerRelation });
    await db.execute(sql`
      INSERT INTO owner_usage (user_id, period, count)
      VALUES (${userId}::uuid, ${currentUsagePeriod()}, ${count})
      ON CONFLICT (user_id, period) DO UPDATE SET count = ${count}
    `);
    return { userId, key: key.key };
  }

  function req(key: string) {
    return new Request("https://vet402.com/api/v1/wallets/0x0000000000000000000000000000000000000001/score", {
      headers: { authorization: `Bearer ${key}` },
    });
  }

  async function call(key: string) {
    const { authorizeApiRequest, withRateLimitHeaders } = await import("@/lib/api/guard");
    const { withQuotaNoticeBody } = await import("@/lib/api/quota-notice");
    const { NextResponse } = await import("next/server");
    const request = req(key);
    const auth = await authorizeApiRequest(request, 1);
    if (!auth.ok) return { status: auth.error.status, body: await auth.error.json(), headers: auth.error.headers };
    const res = await withQuotaNoticeBody(request, withRateLimitHeaders(NextResponse.json({ ok: true }), auth.ctx.rateLimit));
    return { status: res.status, body: await res.json(), headers: res.headers };
  }

  test("2,400th call of a free key carries the 80% notice once; 2,401st does not", async () => {
    const { key } = await seed("external", 2_398);
    const a = await call(key); // 2,399
    assert.equal(a.status, 200);
    assert.equal(a.body.quota_notice, undefined);
    assert.equal(a.headers.get("X-Vet402-Quota-Notice"), null);

    const b = await call(key); // 2,400
    assert.equal(b.status, 200);
    assert.equal(b.headers.get("X-RateLimit-Used"), "2400");
    assert.equal(b.body.quota_notice?.level, "quota80");
    assert.equal(b.body.quota_notice?.pro?.ref, "quota80");
    assert.match(b.body.quota_notice?.pro?.pay_url, /\/api\/v1\/billing\/pro\/usdc\?ref=quota80$/);
    assert.equal(b.headers.get("X-Vet402-Quota-Notice"), "quota80");

    const c = await call(key); // 2,401
    assert.equal(c.status, 200);
    assert.equal(c.headers.get("X-RateLimit-Used"), "2401");
    assert.equal(c.body.quota_notice, undefined);
    assert.equal(c.headers.get("X-Vet402-Quota-Notice"), null);
  });

  test("a refund that re-crosses 2,400 does not notify a second time", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { currentUsagePeriod } = await import("@/lib/api/rate-limit");
    const { key, userId } = await seed("external", 2_399);
    const first = await call(key);
    assert.equal(first.body.quota_notice?.level, "quota80");
    await getDb()!.execute(sql`
      UPDATE owner_usage SET count = 2399 WHERE user_id = ${userId}::uuid AND period = ${currentUsagePeriod()}
    `);
    const again = await call(key);
    assert.equal(again.headers.get("X-RateLimit-Used"), "2400");
    assert.equal(again.body.quota_notice, undefined);
  });

  test("a self key gets no notice at the 2,400th call", async () => {
    const { key } = await seed("self", 2_399);
    const r = await call(key);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("X-RateLimit-Used"), "2400");
    assert.equal(r.body.quota_notice, undefined);
    assert.equal(r.headers.get("X-Vet402-Quota-Notice"), null);
  });

  test("3,001st call: 429 keeps its error word and carries Pro fields equal to the Pro constants", async () => {
    const { PRO_USDC_NETWORK, PRO_USDC_PERIOD_DAYS, PRO_USDC_PRICE_ATOMIC, PRO_USDC_PATH } = await import(
      "@/lib/billing/pro-usdc-plan"
    );
    const { BILLING_PLANS } = await import("@/lib/billing/plans");
    const { key } = await seed("external", 3_000);
    const r = await call(key);
    assert.equal(r.status, 429);
    assert.equal(r.body.error, "rate_limit_exceeded");
    assert.equal(r.body.pro.method, "POST");
    assert.ok(r.body.pro.pay_url.endsWith(`${PRO_USDC_PATH}?ref=quota100`));
    assert.equal(r.body.pro.price_atomic, PRO_USDC_PRICE_ATOMIC);
    assert.equal(r.body.pro.price_usdc, "49");
    assert.equal(r.body.pro.network, PRO_USDC_NETWORK);
    assert.equal(r.body.pro.period_days, PRO_USDC_PERIOD_DAYS);
    assert.equal(r.body.pro.monthly_limit, BILLING_PLANS.pro.monthlyLimit);
    assert.equal(r.body.quota_notice, undefined);
  });

  test("dashboard overview shows the notice at 80% for a free key and not for a self key", async () => {
    const { getDashboardOverview } = await import("@/lib/dashboard/data");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const ext = await seed("external", 2_400);
    const self = await seed("self", 2_400);
    const idOf = async (userId: string) => {
      const raw = await getDb()!.execute(sql`SELECT id::text AS id FROM api_keys WHERE user_id = ${userId}::uuid`);
      const rows = (Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows) as { id: string }[];
      return rows[0].id;
    };
    const a = await getDashboardOverview(await idOf(ext.userId));
    assert.equal(a.quotaNotice?.level, "quota80");
    assert.equal("ownerRelation" in (a.apiKey ?? {}), false);
    const b = await getDashboardOverview(await idOf(self.userId));
    assert.equal(b.quotaNotice, null);
  });
}
