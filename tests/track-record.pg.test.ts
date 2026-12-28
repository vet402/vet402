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
    await db.execute(sql`TRUNCATE x402_payer_refund_transfers`);
    const refund = async (txHash: string, toAddress: string, daysAgo: number) => {
      const at = new Date(Date.now() - daysAgo * 86_400_000);
      await db.insert(schema.x402PayerRefundTransfers).values({
        chain: BASE, txHash, logIndex: 0, fromAddress: "0xseller", toAddress, asset: "usdc", amount: "1", blockNumber: BigInt(1), blockTime: at,
      });
    };
    return { refund, listing, buy, read: () => readTrackRecord(db) };
  };

  /** [送った, 返った, 確かめられない, 決済せず, 届かず, 4xx, 見ていない] */
  const row = (g: import("@/lib/observatory/track-record").TrackRecordGroup) => [
    g.paymentsSent, g.contentCameBack, g.contentCameBackPaymentNotConfirmed, g.noSettledPaymentFound,
    g.settledNotDelivered, g.settledNotJudged.http4xx, g.settledNotJudged.resultNotSeen,
  ];
  const NONE = [0, 0, 0, 0, 0, 0, 0];

  test("none, content, not delivered, content on one URL", async () => {
    const { listing, buy, read } = await setup();
    const a = await listing("a.example/x");
    await buy(a, 50, 200);
    await buy(a, 40, 200);
    await buy(a, 30, 500);
    await buy(a, 20, 200);
    const r = await read();
    assert.deepEqual(row(r.noPreviousPayment), [1, 1, 0, 0, 0, 0, 0]);
    assert.deepEqual(row(r.afterContentCameBack), [2, 1, 0, 0, 1, 0, 0]);
    assert.deepEqual(row(r.afterNoContent), [1, 1, 0, 0, 0, 0, 0]);
    assert.equal(r.afterContentCameBack.contentCameBackPct, null, "under 30 payments shows no share");
    assert.equal(r.afterContentCameBack.medianDaysSincePrevious, 10);
    assert.equal(r.noPreviousPayment.medianDaysSincePrevious, null);
    assert.equal(r.misses.deliveredThenNot.length, 1);
    assert.equal(r.misses.notDeliveredThenDelivered.length, 1);
    const miss = r.misses.deliveredThenNot[0]!;
    assert.equal(miss.recordUrl, `https://vet402.com/observatory/e/${a}`);
    assert.deepEqual([miss.previousOutcome, miss.nextOutcome, miss.failedHttpStatus, miss.refundTx], ["delivered", "not_delivered", 500, null]);
    assert.equal(r.misses.notDeliveredThenDelivered[0]!.failedHttpStatus, 500);
    assert.ok(miss.previousAt < miss.nextAt);
    assert.match(r.answer, /came back 1 of 2 times where its previous payment/);
  });

  test("another chain starts its own line", async () => {
    const { listing, buy, read } = await setup();
    const a = await listing("a.example/x");
    await buy(a, 20, 200);
    await buy(a, 10, 500, { network: SOL });
    const r = await read();
    assert.equal(r.noPreviousPayment.paymentsSent, 2);
    assert.deepEqual(row(r.afterContentCameBack), NONE);
    assert.match(r.answer, /nothing to compare/);
  });

  test("a sent payment that did not settle counts as no content, as the next and as the previous payment, and is not listed", async () => {
    const { listing, buy, read } = await setup();
    const a = await listing("a.example/x");
    await buy(a, 30, 200);
    await buy(a, 20, 402, { status: "settle_failed" });
    await buy(a, 10, 200);
    for (const [i, [status, http]] of ([["settle_failed", null], ["settle_failed", 400], ["settle_failed", 202], ["gateway_not_charged_expired", 402]] as const).entries())
      await buy(await listing(`n${i}.example/x`), 5, http, { status });
    const r = await read();
    assert.deepEqual(row(r.afterContentCameBack), [1, 0, 0, 1, 0, 0, 0]);
    assert.deepEqual(row(r.afterNoContent), [1, 1, 0, 0, 0, 0, 0]);
    assert.deepEqual(row(r.noPreviousPayment), [5, 1, 0, 4, 0, 0, 0]);
    assert.deepEqual(r.misses, { deliveredThenNot: [], notDeliveredThenDelivered: [] });
  });

  test("content that came back without a confirmed payment counts as content, is counted apart, and is not listed", async () => {
    const { listing, buy, read } = await setup();
    for (const [i, status] of ["delivered_no_receipt", "settle_claim_refuted", "settle_claimed_unverifiable"].entries()) {
      const e = await listing(`u${i}.example/x`);
      await buy(e, 20, 200, { status });
      await buy(e, 10, 500);
    }
    await buy(await listing("empty.example/x"), 5, 200, { status: "delivered_no_receipt", payloadNonEmpty: false });
    const r = await read();
    assert.deepEqual(row(r.noPreviousPayment), [4, 3, 3, 1, 0, 0, 0]);
    assert.deepEqual(row(r.afterContentCameBack), [3, 0, 0, 0, 3, 0, 0]);
    assert.equal(r.misses.deliveredThenNot.length, 0);
  });

  test("attempts stopped before payment, waiting, hidden or sent from an empty wallet stay out of the line", async () => {
    const { listing, buy, read } = await setup();
    const a = await listing("a.example/x");
    await buy(a, 30, 200);
    await buy(a, 25, 500, { blindUntil: new Date(Date.now() + 86_400_000) });
    await buy(a, 24, null, { status: "over_cap", blindUntil: new Date(Date.now() + 86_400_000) });
    await buy(a, 23, 500, { status: "settle_claimed" });
    await buy(a, 22, null, { status: "in_flight" });
    const stopped = ["no_eligible_accept", "over_cap", "price_mismatch", "payto_mismatch", "payto_operator_self", "no_402", "request_error", "no_fee_payer", "budget_denied", "halted"];
    for (const status of stopped) await buy(a, 21, null, { status });
    await buy(a, 20, 200);
    let r = await read();
    assert.deepEqual([row(r.noPreviousPayment)[0], row(r.afterContentCameBack), row(r.afterNoContent)], [1, [1, 1, 0, 0, 0, 0, 0], NONE]);
    assert.deepEqual(r.leftOut, { stoppedBeforePayment: stopped.length, waitingForResult: 2, vet402WalletUnfunded: 0 });
    // 期限の過ぎた伏せ購入は公開の行
    await buy(a, 10, 500, { blindUntil: new Date(Date.now() - 86_400_000) });
    r = await read();
    assert.equal(r.misses.deliveredThenNot.length, 1);
  });

  test("a payment refused while vet402's own wallet was empty is not the previous payment", async () => {
    const { listing, buy, read } = await setup();
    const a = await listing("a.example/x");
    await buy(a, 0, 402, { status: "settle_failed", attemptedAt: new Date("2026-09-14T00:00:00Z") });
    await buy(a, 5, 200);
    const r = await read();
    assert.deepEqual([r.noPreviousPayment.paymentsSent, r.afterNoContent.paymentsSent], [1, 0]);
  });

  test("the previous payment is found outside the window, and old payments are not counted", async () => {
    const { listing, buy, read } = await setup();
    const a = await listing("a.example/x");
    await buy(a, 90, 200);
    await buy(a, 80, null, { status: "over_cap" });
    await buy(a, 5, 200);
    const r = await read();
    assert.deepEqual([r.noPreviousPayment.paymentsSent, r.afterContentCameBack.paymentsSent, r.leftOut.stoppedBeforePayment], [0, 1, 0]);
  });

  test("two listings of one URL share a line with both records linked, and the delivery ledger copy is left out", async () => {
    const { listing, buy, read } = await setup();
    const a = await listing("a.example/x");
    const b = await listing("a.example/x", "pay_skills");
    const ledger = await listing("a.example/x", "vet402_delivery_ledger");
    await buy(a, 30, 200);
    await buy(ledger, 25, 500);
    await buy(ledger, 24, null, { status: "over_cap" });
    await buy(b, 20, 500);
    const r = await read();
    assert.deepEqual([r.noPreviousPayment.paymentsSent, r.afterContentCameBack.paymentsSent, r.afterNoContent.paymentsSent, r.leftOut.stoppedBeforePayment], [1, 1, 0, 0]);
    const m = r.misses.deliveredThenNot[0]!;
    assert.deepEqual([m.recordUrl, m.previousRecordUrl], [b, a].map((id) => `https://vet402.com/observatory/e/${id}`));
  });

  test("settled results follow delivery.ts, and a 4xx or an unseen result is counted but not listed", async () => {
    const { listing, buy, read } = await setup();
    for (const [key, http, empty] of [["p", 404, false], ["q", 202, false], ["r", null, false], ["s", 200, true]] as const) {
      const e = await listing(`${key}.example/x`);
      await buy(e, 20, 200);
      await buy(e, 10, http, empty ? { payloadNonEmpty: false } : {});
      await buy(e, 5, 200);
    }
    const r = await read();
    assert.deepEqual(row(r.afterContentCameBack), [4, 0, 0, 0, 1, 1, 2]);
    assert.deepEqual(row(r.afterNoContent), [4, 4, 0, 0, 0, 0, 0]);
    for (const list of [r.misses.deliveredThenNot, r.misses.notDeliveredThenDelivered]) assert.deepEqual(list.map((m) => m.url), ["https://s.example/x"]);
  });

  test("a refund is shown when the answer names a transfer back to the payer, on either side of the pair", async () => {
    const { listing, buy, refund, read } = await setup();
    const a = await listing("a.example/x");
    const b = await listing("b.example/x");
    const failed = (tx: string) => ({ payer: "0xPayer", rawResponseMeta: { bodyHead: `{"refundTx":"${tx}"}` } });
    await buy(a, 30, 200);
    await buy(a, 20, 502, failed("0xAAA1"));
    await buy(a, 10, 200);
    await buy(b, 30, 200);
    await buy(b, 20, 502, failed("0xbbb1"));
    await buy(b, 10, 502, failed("0xccc1"));
    await refund("0xaaa1", "0xpayer", 19);
    await refund("0xbbb1", "0xsomeoneelse", 19);
    await refund("0xccc1", "0xpayer", 15); // 購入より前の送金
    const r = await read();
    assert.deepEqual(r.misses.deliveredThenNot.map((m) => m.refundTx).sort(), ["0xaaa1", null]);
    assert.deepEqual(r.misses.notDeliveredThenDelivered.map((m) => m.refundTx), ["0xaaa1"]);
    await refund("0xccc1d", "0xpayer", 9);
    await buy(b, 5, 200);
    assert.deepEqual((await read()).misses.notDeliveredThenDelivered.map((m) => m.refundTx), [null, "0xaaa1"]);
  });

  test("one vote per URL and per host does not let a busy URL set the share", async () => {
    const { listing, buy, read } = await setup();
    // 30 ホスト: 1 つは 2 URL（12 回とも返る URL と、返らない URL）、残り 29 は 1 回ずつ返らない。
    const busy = await listing("busy.example/x");
    for (let d = 20; d >= 8; d--) await buy(busy, d, 200);
    for (const key of ["busy.example/y", ...Array.from({ length: 29 }, (_, i) => `h${i}.example/x`)]) {
      const e = await listing(key);
      await buy(e, 20, 200);
      await buy(e, 10, 500);
    }
    const g = (await read()).afterContentCameBack;
    assert.deepEqual([g.paymentsSent, g.contentCameBack, g.contentCameBackPct], [42, 12, 28.6]);
    assert.deepEqual(g.onePerUrl, { count: 31, meanContentCameBackPct: 3.2 });
    assert.deepEqual(g.onePerSellerHost, { count: 30, meanContentCameBackPct: 3.1 });
  });
}
