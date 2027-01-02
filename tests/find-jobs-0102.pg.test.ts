// find-jobs-0102: 30 日に候補が無い仕事を、入口の route から本物の SQL で 90 日まで読む（TEST_DATABASE_URL 必須）。
// 隠した購入・30 日の中の失敗・8 割に届かない掲載は、90 日の読みでも出ない。
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("find-jobs-0102 pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  const DAY = 86_400_000;
  const BASE = "eip155:8453";
  const load = async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    return { db: getDb()!, sql, schema: await import("@/lib/db/schema") };
  };
  const wipe = async () => {
    const { db, sql } = await load();
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases RESTART IDENTITY CASCADE`);
  };
  after(async () => {
    (await import("@/lib/api/check-seller-cache")).__setCheckSellerCacheForTests(null);
    await wipe();
  });

  let n = 0;
  type Buy = { days: number; ok?: boolean; blind?: boolean };
  async function add(host: string, buys: Buy[]) {
    const { db, schema } = await load();
    const { resourceId } = await import("@/lib/ids/canonical");
    const url = `https://${host}/api/company-financials`;
    const payTo = "0x" + (++n).toString(16).padStart(40, "0");
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: `${host}/api/company-financials`, resourceUrl: url, canonicalUrl: url, resourceId: resourceId("GET", url), source: "cdp_bazaar", network: BASE, method: "GET", payTo,
        payeeId: `${BASE}:${payTo}`, description: "Company income statement and balance sheet.", priceAmount: "1000", status: "active",
      } as typeof schema.x402Endpoints.$inferInsert)
      .returning();
    for (const h of [1, 3]) {
      await db.insert(schema.x402L0Probes).values({
        endpointId: ep!.id, probedAt: new Date(Date.now() - h * 3_600_000), verdict: "pass", method: "GET", dialect: "x402v2", httpStatus: 402,
        has402Challenge: true, acceptsValid: true, priceConsistent: true, metadataConsistent: true,
      } as never);
    }
    for (const b of buys) {
      await db.insert(schema.x402L1Purchases).values({
        endpointId: ep!.id, attemptedAt: new Date(Date.now() - b.days * DAY), status: "settled", httpStatusPaid: b.ok === false ? 500 : 200, payloadNonEmpty: b.ok !== false,
        txHash: "0x" + (++n).toString(16).padStart(64, "0"), network: BASE, payTo, asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", amountUnits: "1000", spentUnits: "1000",
        l2Schema: "undeclared", rawResponseMeta: { contentType: "application/json" },
        ...(b.blind ? { blindUntil: new Date(Date.now() + DAY) } : {}),
      } as never);
    }
  }

  async function find() {
    const cache = await import("@/lib/api/check-seller-cache");
    cache.__resetCheckSellerLatencyHelpersForTests();
    cache.__setCheckSellerCacheForTests(((fn: () => Promise<unknown>) => async () => fn()) as never);
    const { NextRequest } = await import("next/server");
    const { GET } = await import("@/app/api/v1/find/route");
    const res = await GET(new NextRequest("https://vet402.com/api/v1/find?q=Toyota%20financials&limit=10", { headers: { "x-forwarded-for": "203.0.113.7" } }));
    assert.equal(res.status, 200);
    return (await res.json()) as { alternatives: Record<string, unknown>[]; window_days: number; window_note?: string };
  }
  const hosts = (a: { alternatives: Record<string, unknown>[] }) => a.alternatives.map((r) => new URL(String(r.url)).host).sort();

  test("30 日に 1 つも無ければ 90 日。出るのは、30 日の中で試していない、8 割届いた掲載だけ", async () => {
    await wipe();
    await add("old.example", [{ days: 40 }, { days: 50 }]);
    await add("poor.example", [{ days: 40 }, { days: 45, ok: false }, { days: 50, ok: false }]);
    await add("hidden.example", [{ days: 40, blind: true }, { days: 50, blind: true }]);
    await add("failed-now.example", [{ days: 5, ok: false }, ...[40, 45, 50, 55, 60, 65].map((days) => ({ days }))]);
    await add("ancient.example", [{ days: 100 }]);
    const a = await find();
    assert.deepEqual(hosts(a), ["old.example"]);
    assert.equal(a.window_days, 90);
    assert.match(a.window_note!, /last 30 days/);
    const r = a.alternatives[0]!;
    assert.deepEqual([r.delivered_30d, r.paid_attempts_30d, r.delivered_90d, r.paid_attempts_90d], [0, 0, 2, 2]);
    assert.equal(typeof r.last_delivered_at, "string");
    assert.ok(Math.abs(Date.parse(String(r.last_delivered_at)) - (Date.now() - 40 * DAY)) < 3_600_000);
    assert.equal(r.delivered_rate, "2 of 2 in 90 days");
    assert.deepEqual(r.delivered_by_network_90d, { [BASE]: 2 });
    assert.ok(!("delivered_by_network" in r));
  });

  test("30 日に 1 つでもあれば、古い掲載は足さない", async () => {
    await wipe();
    await add("old.example", [{ days: 40 }, { days: 50 }]);
    await add("new.example", [{ days: 2 }, { days: 3 }]);
    const a = await find();
    assert.deepEqual(hosts(a), ["new.example"]);
    assert.equal(a.window_days, 30);
    assert.equal(a.window_note, undefined);
    assert.ok(!("delivered_90d" in a.alternatives[0]!));
    assert.deepEqual(a.alternatives[0]!.delivered_by_network, { [BASE]: 2 });
    assert.ok(!("delivered_by_network_90d" in a.alternatives[0]!));
  });
}
