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
    const { key, userId } = await seed("external", 2_398);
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

    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const raw = await getDb()!.execute(sql`SELECT level FROM quota_notices WHERE account_id = ${userId}::uuid`);
    const rows = (Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows) as { level: string }[];
    assert.deepEqual(rows.map((r) => r.level), ["quota80"]);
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

  test("first monthly 429 records the 100% notice once and sends its header once", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { key, userId } = await seed("external", 3_000);
    const a = await call(key);
    assert.equal(a.status, 429);
    assert.equal(a.headers.get("X-Vet402-Quota-Notice"), "quota100");
    const b = await call(key);
    assert.equal(b.status, 429);
    assert.equal(b.headers.get("X-Vet402-Quota-Notice"), null);
    assert.ok(b.body.pro, "the Pro fields stay on every free 429");
    const raw = await getDb()!.execute(sql`SELECT level FROM quota_notices WHERE account_id = ${userId}::uuid`);
    const rows = (Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows) as { level: string }[];
    assert.deepEqual(rows.map((r) => r.level), ["quota100"]);
  });

  test("weekly funnel: purchase 29 days after the notice counts, 31 days does not; 80% and 100% are separate; self is out", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { loadQuotaNoticeFunnel } = await import("@/lib/api/weekly-pro-meter");
    const db = getDb()!;
    const WEEK = "2026-11-30";
    const END = "2026-12-07";
    const T = "2026-12-01T12:00:00Z";
    const day = 86_400_000;
    const at = (d: number) => new Date(Date.parse(T) + d * day).toISOString();
    const acct = async (rel: "self" | "external", level: string, grantDay: number | null) => {
      const { userId } = await seed(rel, 0);
      await db.execute(sql`
        INSERT INTO quota_notices (account_id, period, level, notified_at)
        VALUES (${userId}::uuid, '2026-12', ${level}, ${T}::timestamptz)
      `);
      if (grantDay !== null) {
        await db.execute(sql`
          INSERT INTO pro_usdc_grants (payment_key, account_id, granted_at, period_end)
          VALUES (${`qn-${userId}`}, ${userId}::uuid, ${at(grantDay)}::timestamptz, ${at(grantDay + 30)}::timestamptz)
        `);
      }
    };
    await acct("external", "quota80", 29); // 数える
    await acct("external", "quota80", 31); // 数えない
    await acct("external", "quota80", null);
    await acct("self", "quota80", 1); // self は数えない
    await acct("external", "quota100", 29);
    await acct("external", "quota100", 1);
    await acct("external", "quota100", 31);
    await acct("external", "quota100", -1); // 通知より前の購入は数えない

    const raw = await loadQuotaNoticeFunnel(db, WEEK, END);
    assert.deepEqual(raw, {
      quota80: { notified: 3, pro_within_30d: 1 },
      quota100: { notified: 4, pro_within_30d: 2 },
    });
    // 社内向けの集計（スクリプト）は同じ数を出す。
    const { readQuotaNoticeWeeks } = await import("../scripts/quota-notice-weekly");
    const weeks = await readQuotaNoticeWeeks(WEEK, 1);
    assert.deepEqual(weeks, [{ week_start: WEEK, week_end: END, ...raw! }]);
    // 公開の /api/v1/usage/weekly には、この欄が無い。
    const { GET } = await import("@/app/api/v1/usage/weekly/route");
    const { NextRequest } = await import("next/server");
    const res = await GET(new NextRequest(`https://vet402.com/api/v1/usage/weekly?week=${WEEK}`));
    const text = await res.text();
    assert.equal(res.status, 200, text.slice(0, 300));
    const body = JSON.parse(text);
    assert.ok(body.pro && typeof body.pro === "object");
    assert.equal("quota_notice" in body.pro, false);
    assert.doesNotMatch(text, /quota_notice|quota80|quota100/);
  });

  test("without quota_notices: the 80% notice still comes once, the weekly field is not_applied", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { loadQuotaNoticeFunnel } = await import("@/lib/api/weekly-pro-meter");
    const db = getDb()!;
    await db.execute(sql`DROP TABLE IF EXISTS quota_notices`);
    try {
      const { key } = await seed("external", 2_399);
      const a = await call(key);
      assert.equal(a.body.quota_notice?.level, "quota80");
      const { key: key2 } = await seed("external", 2_398);
      await call(key2);
      const c = await call(key2);
      assert.equal(c.body.quota_notice?.level, "quota80");
      const d = await call(key2);
      assert.equal(d.body.quota_notice, undefined);
      assert.equal(await loadQuotaNoticeFunnel(db, "2026-11-30", "2026-12-07"), null);
    } finally {
      await db.execute(sql.raw(readFileSync(join(process.cwd(), "scripts/sql/2026-12-16-quota-notices.sql"), "utf8")));
    }
  });

  test("signed body (Vet402-Signature) stays verifiable at the notice call; the notice goes in headers only", async () => {
    const { generateKeyPairSync } = await import("node:crypto");
    const sig = await import("@/lib/signing/response-signature");
    const { authorizeApiRequest } = await import("@/lib/api/guard");
    const { withQuotaNoticeBody } = await import("@/lib/api/quota-notice");
    const prev = process.env.VET402_RESPONSE_SIGNING_KEY;
    const { privateKey } = generateKeyPairSync("ed25519");
    process.env.VET402_RESPONSE_SIGNING_KEY = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
    sig.resetResponseSigningCacheForTests();
    try {
      const { key } = await seed("external", 2_399);
      const request = new Request("https://vet402.com/api/v1/check/batch", {
        method: "POST",
        headers: { authorization: `Bearer ${key}` },
      });
      const auth = await authorizeApiRequest(request, 1);
      assert.ok(auth.ok);
      const signed = sig.signedJson(request, { results: [{ ok: true }] });
      assert.ok(signed.headers.get("Vet402-Signature"));
      const out = await withQuotaNoticeBody(request, signed);
      assert.equal(out.headers.get("X-Vet402-Quota-Notice"), "quota80");
      const body = await out.json();
      assert.equal(body.quota_notice, undefined);
      assert.equal(
        sig.verifyResponseSignature(out.headers.get("Vet402-Signature"), "/api/v1/check/batch", body, sig.getResponseSigningJwks()),
        true,
      );
    } finally {
      if (prev === undefined) delete process.env.VET402_RESPONSE_SIGNING_KEY;
      else process.env.VET402_RESPONSE_SIGNING_KEY = prev;
      sig.resetResponseSigningCacheForTests();
    }
  });

  test("refunding the notice call below 2,400 gives the mark back; the next crossing notifies", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { authorizeApiRequest, refundRateLimitUnits } = await import("@/lib/api/guard");
    const { withQuotaNoticeBody } = await import("@/lib/api/quota-notice");
    const { NextResponse } = await import("next/server");
    const { key, userId } = await seed("external", 2_399);
    const request = req(key);
    const auth = await authorizeApiRequest(request, 1);
    assert.ok(auth.ok);
    await refundRateLimitUnits(auth.ctx, 1, auth.ctx.rateLimit);
    const raw = await getDb()!.execute(sql`SELECT level FROM quota_notices WHERE account_id = ${userId}::uuid`);
    const rows = (Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows) as unknown[];
    assert.equal(rows.length, 0);
    const out = await withQuotaNoticeBody(request, NextResponse.json({ ok: true }));
    assert.equal((await out.json()).quota_notice, undefined);
    assert.equal(out.headers.get("X-Vet402-Quota-Notice"), null);
    const again = await call(key);
    assert.equal(again.headers.get("X-RateLimit-Used"), "2400");
    assert.equal(again.body.quota_notice?.level, "quota80");
  });

  test("an account with prepaid lookups left is not told that 3,000 means 429", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    process.env.STRIPE_PRICE_PACK_5 = "price_pack5_test";
    process.env.STRIPE_PRICE_PACK_20 = "price_pack20_test";
    process.env.STRIPE_SECRET_KEY = "sk_test_x";
    try {
      const { recordPrepaidPurchase } = await import("@/lib/db/prepaid");
      const { key, userId } = await seed("external", 2_399);
      await recordPrepaidPurchase({
        userId,
        stripeSessionId: `cs_test_${randomUUID()}`,
        priceId: "price_pack5_test",
        credits: 50,
        amountUsdCents: 500,
        isOwnAccount: false,
        purchasedAt: new Date(),
      });
      const r = await call(key);
      const msg: string = r.body.quota_notice?.message ?? "";
      assert.match(msg, /reached 80% of its monthly quota \(2,400 of 3,000 calls used\)/);
      assert.match(msg, /draw on the 50 prepaid lookups left/);
      assert.doesNotMatch(msg, /calls return 429/);
      void getDb;
      void sql;
    } finally {
      delete process.env.STRIPE_PRICE_PACK_5;
      delete process.env.STRIPE_PRICE_PACK_20;
      delete process.env.STRIPE_SECRET_KEY;
    }
  });

  test("after the month's mark is known, later 429s read no key and insert nothing", async () => {
    const guard = await import("@/lib/api/guard");
    const base = guard.__defaultQuotaNoticeDepsForTest();
    const n = { loadKey: 0, markOnce: 0 };
    guard.__setQuotaNoticeDepsForTest({
      ...base,
      loadKey: (id) => (n.loadKey++, base.loadKey(id)),
      markOnce: (l, a, p) => (n.markOnce++, base.markOnce(l, a, p)),
    });
    try {
      const { key } = await seed("external", 3_000);
      const first = await call(key);
      assert.equal(first.status, 429);
      assert.equal(first.headers.get("X-Vet402-Quota-Notice"), "quota100");
      assert.deepEqual(n, { loadKey: 1, markOnce: 1 });
      for (let i = 0; i < 3; i++) {
        const r = await call(key);
        assert.equal(r.status, 429);
        assert.equal(r.headers.get("X-Vet402-Quota-Notice"), null);
      }
      assert.deepEqual(n, { loadKey: 1, markOnce: 1 }, "no extra round trips after the mark is known");
      // 別のインスタンス（記憶なし）でも、INSERT が衝突して 1 回で決まり、その後は増えない。
      const { __resetQuotaNoticeMemoForTest } = await import("@/lib/api/quota-notice");
      __resetQuotaNoticeMemoForTest();
      const other = await call(key);
      assert.equal(other.headers.get("X-Vet402-Quota-Notice"), null);
      await call(key);
      assert.deepEqual(n, { loadKey: 2, markOnce: 2 });
    } finally {
      guard.__setQuotaNoticeDepsForTest(null);
    }
  });

  test("table created mid-month: a mark already in the bucket is recorded, not notified again", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { currentUsagePeriod } = await import("@/lib/api/rate-limit");
    const { __resetQuotaNoticeMemoForTest } = await import("@/lib/api/quota-notice");
    const db = getDb()!;
    const { key, userId } = await seed("external", 2_399);
    await db.execute(sql`DROP TABLE IF EXISTS quota_notices`);
    try {
      const a = await call(key); // 表が無い: 桶で 1 回だけ
      assert.equal(a.body.quota_notice?.level, "quota80");
    } finally {
      await db.execute(sql.raw(readFileSync(join(process.cwd(), "scripts/sql/2026-12-16-quota-notices.sql"), "utf8")));
    }
    __resetQuotaNoticeMemoForTest(); // 別のインスタンス
    await db.execute(sql`
      UPDATE owner_usage SET count = 2399 WHERE user_id = ${userId}::uuid AND period = ${currentUsagePeriod()}
    `);
    const b = await call(key); // 表ができた後に、また 2,400 をまたぐ
    assert.equal(b.headers.get("X-RateLimit-Used"), "2400");
    assert.equal(b.body.quota_notice, undefined);
    assert.equal(b.headers.get("X-Vet402-Quota-Notice"), null);
    const raw = await db.execute(sql`
      SELECT level, (now() - notified_at) < interval '1 hour' AS recent FROM quota_notices WHERE account_id = ${userId}::uuid
    `);
    const rows = (Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows) as { level: string; recent: boolean }[];
    assert.equal(rows.length, 1);
    assert.equal(rows[0].level, "quota80");
    assert.equal(rows[0].recent, true);
  });
}
