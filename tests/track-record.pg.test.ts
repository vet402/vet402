// ============================================================
// /track-record の数え方（手作りの購入の列・実 DB）。
// Run: TEST_DATABASE_URL=postgres:///<db> npx tsx --test --test-force-exit --test-concurrency=1 tests/track-record.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const BASE = "eip155:8453";
const SOL = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";

if (!TEST_DB) {
  test("track-record (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const setup = async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { readTrackRecord } = await import("@/lib/observatory/track-record");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_l1_purchases, x402_endpoints CASCADE`);
    const listing = async (key: string, source = "cdp_bazaar") => {
      const [e] = await db
        .insert(schema.x402Endpoints)
        .values({
          resourceKey: key,
          resourceUrl: `https://${key}`,
          method: "GET",
          source,
          resourceId: createHash("sha256").update(`GET https://${key}`).digest("hex"),
        })
        .returning();
      return e.id;
    };
    const buy = async (
      endpointId: string,
      daysAgo: number,
      http: number | null,
      over: Partial<typeof schema.x402L1Purchases.$inferInsert> = {},
    ) => {
      await db.insert(schema.x402L1Purchases).values({
        id: randomUUID(),
        endpointId,
        status: "settled",
        network: BASE,
        attemptedAt: new Date(Date.now() - daysAgo * 86_400_000),
        httpStatusPaid: http,
        payloadNonEmpty: http === null ? null : true,
        ...over,
      });
    };
    return { listing, buy, read: () => readTrackRecord(db) };
  };

  test("first, delivered, not delivered, delivered on one URL", async () => {
    const { listing, buy, read } = await setup();
    const a = await listing("a.example/x");
    await buy(a, 50, 200);
    await buy(a, 40, 200);
    await buy(a, 30, 500);
    await buy(a, 20, 200);
    const r = await read();
    assert.deepEqual([r.firstPurchase.purchases, r.firstPurchase.delivered], [1, 1]);
    assert.deepEqual([r.afterDelivered.purchases, r.afterDelivered.delivered, r.afterDelivered.deliveredPct], [2, 1, 50]);
    assert.deepEqual(r.afterDelivered.withoutDelivery, { http4xx: 0, resultNotSeen: 0, notDelivered: 1 });
    assert.deepEqual([r.afterNotDelivered.purchases, r.afterNotDelivered.delivered], [1, 1]);
    assert.equal(r.afterDelivered.medianDaysSincePrevious, 10);
    assert.equal(r.firstPurchase.medianDaysSincePrevious, null);
    assert.equal(r.misses.deliveredThenNot.length, 1);
    assert.equal(r.misses.notDeliveredThenDelivered.length, 1);
    const miss = r.misses.deliveredThenNot[0]!;
    assert.equal(miss.recordUrl, `https://vet402.com/observatory/e/${a}`);
    assert.deepEqual([miss.previousOutcome, miss.nextOutcome], ["delivered", "not_delivered"]);
    assert.ok(miss.previousAt < miss.nextAt);
    assert.match(r.answer, /delivered 50\.0% of the time: 1 of 2 purchases from \d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2} UTC\.$/);
  });

  test("another chain starts its own line", async () => {
    const { listing, buy, read } = await setup();
    const a = await listing("a.example/x");
    await buy(a, 20, 200);
    await buy(a, 10, 500, { network: SOL });
    const r = await read();
    assert.equal(r.firstPurchase.purchases, 2);
    assert.equal(r.afterDelivered.purchases, 0);
    assert.equal(r.afterDelivered.deliveredPct, null);
    assert.match(r.answer, /no repeat purchase/);
  });

  test("a hidden purchase and an unsettled one are neither counted nor used as the previous result", async () => {
    const { listing, buy, read } = await setup();
    const a = await listing("a.example/x");
    await buy(a, 30, 200);
    await buy(a, 25, 500, { blindUntil: new Date(Date.now() + 86_400_000) });
    await buy(a, 22, 500, { status: "settle_claimed" });
    await buy(a, 21, 402, { status: "settle_failed" });
    await buy(a, 20, 200);
    let r = await read();
    assert.deepEqual([r.firstPurchase.purchases, r.afterDelivered.purchases, r.afterNotDelivered.purchases], [1, 1, 0]);
    assert.equal(r.afterDelivered.delivered, 1);
    // 期限の過ぎた伏せ購入は公開の行
    await buy(a, 10, 500, { blindUntil: new Date(Date.now() - 86_400_000) });
    r = await read();
    assert.equal(r.misses.deliveredThenNot.length, 1);
  });

  test("the previous purchase is found outside the window, and old purchases are not counted", async () => {
    const { listing, buy, read } = await setup();
    const a = await listing("a.example/x");
    await buy(a, 90, 200);
    await buy(a, 5, 200);
    const r = await read();
    assert.deepEqual([r.firstPurchase.purchases, r.afterDelivered.purchases], [0, 1]);
  });

  test("two listings of one URL share a line, and the delivery ledger copy is left out", async () => {
    const { listing, buy, read } = await setup();
    const a = await listing("a.example/x");
    const b = await listing("a.example/x", "pay_skills");
    const ledger = await listing("a.example/x", "vet402_delivery_ledger");
    await buy(a, 30, 200);
    await buy(ledger, 25, 500);
    await buy(b, 20, null);
    const r = await read();
    assert.deepEqual([r.firstPurchase.purchases, r.afterDelivered.purchases, r.afterNotDelivered.purchases], [1, 1, 0]);
    assert.equal(r.misses.deliveredThenNot[0]!.recordUrl, `https://vet402.com/observatory/e/${b}`);
  });

  test("outcomes follow delivery.ts: 4xx, 202, no answer, empty body", async () => {
    const { listing, buy, read } = await setup();
    for (const [key, http, empty] of [["p", 404, false], ["q", 202, false], ["r", null, false], ["s", 200, true]] as const) {
      const e = await listing(`${key}.example/x`);
      await buy(e, 20, 200);
      await buy(e, 10, http, empty ? { payloadNonEmpty: false } : {});
    }
    const r = await read();
    assert.equal(r.afterDelivered.delivered, 0);
    assert.deepEqual(r.afterDelivered.withoutDelivery, { http4xx: 1, resultNotSeen: 2, notDelivered: 1 });
  });

  test("one vote per URL and per host does not let a busy URL set the rate", async () => {
    const { listing, buy, read } = await setup();
    const busy = await listing("busy.example/x");
    for (let d = 20; d >= 10; d--) await buy(busy, d, 200);
    const quiet = await listing("busy.example/y");
    await buy(quiet, 20, 200);
    await buy(quiet, 10, 500);
    const other = await listing("other.example/x");
    await buy(other, 20, 200);
    await buy(other, 10, 500);
    const g = (await read()).afterDelivered;
    assert.deepEqual([g.purchases, g.delivered], [12, 10]);
    assert.deepEqual(g.onePerUrl, { count: 3, meanDeliveredPct: 33.3 });
    assert.deepEqual(g.onePerSellerHost, { count: 2, meanDeliveredPct: 45.5 });
  });
}
