// ============================================================
// 2026-12-30: /sitemap-observatory.xml は、公開の届いた購入が 2 回以上ある記録頁だけを載せる。
// 伏せた購入（blind_until が未来）を足しても、本文も x-vet402-* の数も変わらない（載る／載らないの差から伏せた購入が分からない）。
// Run: TEST_DATABASE_URL=postgres://$USER@localhost:5432/vouch_test npx tsx --test --test-force-exit tests/sitemap-thin-records-1230.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("thin record sitemap pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  const DAY = 86_400_000;
  let seq = 0;

  async function setup() {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);
    const ep = async (name: string) => {
      const [e] = await db
        .insert(schema.x402Endpoints)
        .values({
          resourceKey: `${name}.example/api`,
          resourceUrl: `https://${name}.example/api`,
          network: "eip155:8453",
          method: "GET",
          payTo: `0x${"1".repeat(40)}`,
          status: "active",
        })
        .returning();
      await db.insert(schema.x402L0Probes).values({ endpointId: e!.id, method: "GET", verdict: "pass", probedAt: new Date(Date.now() - 3_600_000) });
      return e!.id;
    };
    const buy = async (endpointId: string, o: { daysAgo: number; http?: number; status?: string; blindUntil?: Date }) => {
      await db.insert(schema.x402L1Purchases).values({
        endpointId,
        status: o.status ?? "settled",
        httpStatusPaid: o.http ?? 200,
        payloadNonEmpty: true,
        txHash: `0x${(++seq).toString(16).padStart(64, "0")}`,
        attemptedAt: new Date(Date.now() - o.daysAgo * DAY),
        network: "eip155:8453",
        spentUnits: "1000",
        amountUnits: "1000",
        settlementVerified: true,
        payer: `0x${"b".repeat(40)}`,
        ...(o.blindUntil ? { blindUntil: o.blindUntil } : {}),
      });
    };
    return { ep, buy };
  }

  async function read() {
    const { GET } = await import("@/app/sitemap-observatory.xml/route");
    const res = await GET();
    assert.equal(res.status, 200);
    const body = await res.text();
    return {
      body,
      ids: [...body.matchAll(/\/observatory\/e\/([^<]+)</g)].map((m) => m[1]!).sort(),
      headers: Object.fromEntries([...res.headers].filter(([k]) => k.startsWith("x-vet402"))),
    };
  }

  test("two public deliveries are listed, one is left out and counted, and the older one may be outside 30 days", async () => {
    const { ep, buy } = await setup();
    const one = await ep("one");
    await buy(one, { daysAgo: 1 });
    const two = await ep("two");
    await buy(two, { daysAgo: 1 });
    await buy(two, { daysAgo: 60 });
    const old = await ep("old");
    await buy(old, { daysAgo: 40 });
    await buy(old, { daysAgo: 60 });
    const failed = await ep("failed");
    await buy(failed, { daysAgo: 1 });
    await buy(failed, { daysAgo: 2 });
    await buy(failed, { daysAgo: 3, http: 500 });
    const unseen = await ep("unseen");
    await buy(unseen, { daysAgo: 1 });
    await buy(unseen, { daysAgo: 2, http: 202 });
    await ep("probe-only");
    const r = await read();
    assert.deepEqual(r.ids, [two]);
    assert.equal(r.headers["x-vet402-rows"], "1");
    assert.equal(r.headers["x-vet402-thin-excluded"], "2", "one and unseen");
    assert.equal(r.headers["x-vet402-noindex-excluded"], "2", "old and failed");
  });

  test("a hidden purchase changes neither the body nor any count, whatever its result", async () => {
    const { ep, buy } = await setup();
    const none = await ep("none");
    const one = await ep("one");
    await buy(one, { daysAgo: 1 });
    const two = await ep("two");
    await buy(two, { daysAgo: 1 });
    await buy(two, { daysAgo: 2 });
    const old = await ep("old");
    await buy(old, { daysAgo: 40 });
    await buy(old, { daysAgo: 41 });
    const before = await read();
    assert.deepEqual(before.ids, [two]);
    const until = new Date(Date.now() + 5 * DAY);
    for (const id of [none, one, two, old]) {
      await buy(id, { daysAgo: 0.1, blindUntil: until });
      await buy(id, { daysAgo: 0.2, blindUntil: until });
      assert.deepEqual(await read(), before, "delivered and hidden");
      await buy(id, { daysAgo: 0.3, http: 500, blindUntil: until });
      await buy(id, { daysAgo: 0.4, http: 402, status: "settle_failed", blindUntil: until });
      assert.deepEqual(await read(), before, "not delivered and hidden");
    }
  });

  test("a purchase counts once its hiding time has passed", async () => {
    const { ep, buy } = await setup();
    const id = await ep("opened");
    await buy(id, { daysAgo: 1 });
    await buy(id, { daysAgo: 3, blindUntil: new Date(Date.now() - DAY) });
    assert.deepEqual((await read()).ids, [id]);
  });
}
