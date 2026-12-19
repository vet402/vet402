// ============================================================
// seller_page_views_daily（2026-12-12）を本物の Postgres で固定する。
//
//   - 一覧にある host（Base の出品、または購入行のある host）の seller_page_view で、その UTC 日の count が 1 増える
//   - 一覧に無い host・空・長すぎ・制御文字は行を増やさない
//   - 表が無いとき POST は 204 のまま。site_events_daily の /sellers/[host] は増える
//   - 400 日より古い行は purge-logs が消す
//
// Run: TEST_DATABASE_URL=postgresql://localhost:5432/<local db> \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/seller-page-views.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("seller page views daily (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const DAY = 24 * 60 * 60 * 1000;
  const utcDay = (offsetDays: number) => new Date(Date.now() - offsetDays * DAY).toISOString().slice(0, 10);

  test("seller_page_views_daily: 一覧の host だけ数え、表が無くても応答は 204", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { setAfterResponseSchedulerForTest } = await import("@/lib/util/after-response");
    const { POST } = await import("../src/app/api/v1/site-events/route");
    const db = getDb()!;
    const rows = (raw: unknown) =>
      (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];

    const pending: Promise<unknown>[] = [];
    setAfterResponseSchedulerForTest((fn) => {
      pending.push(Promise.resolve().then(fn));
    });
    const flush = async () => {
      const batch = pending.splice(0);
      await Promise.all(batch);
    };

    const send = async (path: string) => {
      const res = await POST(
        new Request("http://localhost/api/v1/site-events", {
          method: "POST",
          headers: {
            "user-agent": "Mozilla/5.0",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "x-forwarded-for": "203.0.113.50",
          },
          body: JSON.stringify({ e: "seller_page_view", p: path, r: "internal" }),
        }) as never,
      );
      await flush();
      return res;
    };

    const viewCount = async (host: string) => {
      const got = rows(
        await db.execute(sql`SELECT count FROM seller_page_views_daily WHERE host = ${host}`),
      );
      return got.reduce((sum, row) => sum + Number(row.count), 0);
    };
    const siteEventsForSellers = async () => {
      const got = rows(
        await db.execute(
          sql`SELECT coalesce(sum(count), 0) AS n FROM site_events_daily WHERE event = 'seller_page_view' AND path = '/sellers/[host]'`,
        ),
      );
      return Number(got[0]?.n ?? 0);
    };

    try {
      await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases, site_events_daily, seller_page_views_daily`);
      await db.insert(schema.x402Endpoints).values([
        { resourceKey: "shop.example/a", resourceUrl: "https://shop.example/a", network: "eip155:8453", method: "GET", status: "active", priceAmount: "1000" },
        { resourceKey: "edge.example/a", resourceUrl: "https://edge.example/a", network: "eip155:5042", method: "GET", status: "active", priceAmount: "1000" },
        { resourceKey: "quiet.example/x", resourceUrl: "https://quiet.example/x", network: "eip155:5042", method: "GET", status: "active", priceAmount: "1000" },
      ]);
      const [edge] = await db
        .select({ id: schema.x402Endpoints.id })
        .from(schema.x402Endpoints)
        .where(sql`${schema.x402Endpoints.resourceKey} = 'edge.example/a'`);
      await db.insert(schema.x402L1Purchases).values({
        endpointId: edge.id,
        status: "settled",
        httpStatusPaid: 200,
        txHash: `0x${"ab".repeat(32)}`,
        attemptedAt: new Date("2026-09-20T00:00:00Z"),
        network: "eip155:5042",
        spentUnits: "0",
        amountUnits: "1000",
      });

      const beforeSite = await siteEventsForSellers();
      const res = await send("/sellers/%20Shop.Example:443%20");
      assert.equal(res.status, 204);
      assert.equal(await res.text(), "");
      assert.equal(await viewCount("shop.example"), 1);
      assert.equal(await siteEventsForSellers(), beforeSite + 1);
      const grouped = rows(
        await db.execute(
          sql`SELECT path FROM site_events_daily WHERE event = 'seller_page_view' AND path LIKE '%shop.example%'`,
        ),
      );
      assert.equal(grouped.length, 0, "site_events_daily keeps the grouped path and does not store the host");

      const again = await send("/sellers/shop.example");
      assert.equal(again.status, 204);
      assert.equal(await viewCount("shop.example"), 2);

      const edgeRes = await send("/sellers/edge.example");
      assert.equal(edgeRes.status, 204);
      assert.equal(await viewCount("edge.example"), 1);

      const hostsBeforeRejects = rows(
        await db.execute(sql`SELECT host, count FROM seller_page_views_daily ORDER BY host`),
      );
      for (const path of [
        "/sellers/quiet.example",
        "/sellers/nobody.example",
        "/sellers/",
        "/sellers/%20%20",
        `/sellers/${"a".repeat(254)}`,
        "/sellers/bad%0Ahost",
        "/sellers/bad%00host",
      ]) {
        const rejected = await send(path);
        assert.equal(rejected.status, 204, path);
      }
      const hostsAfterRejects = rows(
        await db.execute(sql`SELECT host, count FROM seller_page_views_daily ORDER BY host`),
      );
      assert.deepEqual(hostsAfterRejects, hostsBeforeRejects);

      const siteBeforeMissing = await siteEventsForSellers();
      const shopBeforeMissing = await viewCount("shop.example");
      await db.execute(sql`ALTER TABLE seller_page_views_daily RENAME TO seller_page_views_daily_hidden`);
      try {
        const missing = await send("/sellers/shop.example");
        assert.equal(missing.status, 204);
        assert.equal(await missing.text(), "");
        assert.equal(missing.headers.get("cache-control"), "no-store");
        assert.equal(await siteEventsForSellers(), siteBeforeMissing + 1);
      } finally {
        await db.execute(sql`ALTER TABLE seller_page_views_daily_hidden RENAME TO seller_page_views_daily`);
      }
      assert.equal(await viewCount("shop.example"), shopBeforeMissing);
    } finally {
      setAfterResponseSchedulerForTest(null);
    }
  });

  test("purge-logs: seller_page_views_daily は 400 日より古い行を消す", async () => {
    const { purgeExpiredLogs, SELLER_PAGE_VIEW_RETENTION_DAYS } = await import("@/lib/cron/log-retention");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    const rows = (raw: unknown) =>
      (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
    assert.equal(SELLER_PAGE_VIEW_RETENTION_DAYS, 400);
    await db.execute(sql`TRUNCATE seller_page_views_daily`);
    const oldDay = utcDay(401);
    const keptDay = utcDay(400);
    await db.execute(sql`INSERT INTO seller_page_views_daily (day, host, count) VALUES
      (${oldDay}::date, 'old.example', 2),
      (${keptDay}::date, 'keep.example', 3)`);
    const r = await purgeExpiredLogs();
    assert.equal(r.sellerPageViewsDeleted, 1, JSON.stringify(r));
    const left = rows(await db.execute(sql`SELECT host FROM seller_page_views_daily ORDER BY host`)).map((x) => x.host);
    assert.deepEqual(left, ["keep.example"]);

    await db.execute(sql`ALTER TABLE seller_page_views_daily RENAME TO seller_page_views_daily_hidden`);
    try {
      const missing = await purgeExpiredLogs();
      assert.equal(missing.sellerPageViewsDeleted, null);
      assert.equal(typeof missing.trustEventsDeleted, "number");
    } finally {
      await db.execute(sql`ALTER TABLE seller_page_views_daily_hidden RENAME TO seller_page_views_daily`);
    }
  });

  test("seller_plan_host_view: /sellers/plan?host= で一覧の host だけ site_events_daily に source=host", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { setAfterResponseSchedulerForTest } = await import("@/lib/util/after-response");
    const { POST } = await import("../src/app/api/v1/site-events/route");
    const db = getDb()!;
    const rows = (raw: unknown) =>
      (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];

    const pending: Promise<unknown>[] = [];
    setAfterResponseSchedulerForTest((fn) => {
      pending.push(Promise.resolve().then(fn));
    });
    const flush = async () => {
      await Promise.all(pending.splice(0));
    };
    const send = async (body: { e: string; p: string; r: string }) => {
      const res = await POST(
        new Request("http://localhost/api/v1/site-events", {
          method: "POST",
          headers: {
            "user-agent": "Mozilla/5.0",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }) as never,
      );
      await flush();
      return res;
    };
    try {
      await db.execute(sql`TRUNCATE x402_endpoints, site_events_daily`);
      await db.insert(schema.x402Endpoints).values([
        { resourceKey: "shop.example/a", resourceUrl: "https://shop.example/a", network: "eip155:8453", method: "GET", status: "active", priceAmount: "1000" },
      ]);
      await send({ e: "page_view", p: "/sellers/plan", r: "direct" });
      await send({ e: "seller_plan_host_view", p: "/sellers/plan", r: "shop.example" });
      await send({ e: "seller_plan_host_view", p: "/sellers/plan", r: "nobody.example" });
      const planRows = rows(
        await db.execute(
          sql`SELECT event, path, source, count FROM site_events_daily WHERE path = '/sellers/plan' ORDER BY event, source`,
        ),
      );
      assert.deepEqual(
        planRows.map((r) => ({ event: r.event, path: r.path, source: r.source, count: Number(r.count) })),
        [
          { event: "page_view", path: "/sellers/plan", source: "direct", count: 1 },
          { event: "seller_plan_host_view", path: "/sellers/plan", source: "shop.example", count: 1 },
        ],
      );
    } finally {
      setAfterResponseSchedulerForTest(null);
    }
  });

  test("scripts/seller-page-views-weekly.ts は週と host ごとに読むだけ", async () => {
    const { spawnSync } = await import("node:child_process");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE seller_page_views_daily`);
    await db.execute(sql`INSERT INTO seller_page_views_daily (day, host, count) VALUES
      ('2026-12-07'::date, 'shop.example', 1),
      ('2026-12-09'::date, 'shop.example', 4),
      ('2026-12-09'::date, 'edge.example', 2),
      ('2026-12-14'::date, 'shop.example', 8)`);
    const out = spawnSync("./node_modules/.bin/tsx", ["scripts/seller-page-views-weekly.ts"], {
      encoding: "utf8",
      env: { ...process.env, DATABASE_URL: TEST_DB, TEST_DATABASE_URL: TEST_DB },
    });
    assert.equal(out.status, 0, out.stderr);
    assert.equal(
      out.stdout,
      [
        "week\thost\tcount",
        "2026-12-07\tedge.example\t2",
        "2026-12-07\tshop.example\t5",
        "2026-12-14\tshop.example\t8",
        "",
      ].join("\n"),
    );
  });
}
