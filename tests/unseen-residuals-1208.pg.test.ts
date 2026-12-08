// ============================================================
// 2026-12-08.1 の残り（結果を見届けていない行＝202 と応答なし）の DB 統合試験。
// - /purchases（getEndpointPurchases）: deliveryRatePct の分母から外し、settledResultUnseenCount に数える
// - 記録頁の noindex・sitemap（readEndpointsWithUndeliveredL1）: 見届けていない行だけの出品を「届かなかった」に入れない
// - 支払い先の宣言の索引（readHostsWithPayeeClaim）: 最新が見届けていない行の host を落とさない
// Run: TEST_DATABASE_URL=postgres://$USER@localhost:5432/vet402test \
//   npx tsx --test --test-concurrency=1 --test-force-exit tests/unseen-residuals-1208.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("unseen residuals pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  async function setup() {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases, verified_payees`);
    let seq = 0;
    const tx = () => `0x${(++seq).toString(16).padStart(64, "0")}`;
    const ep = async (host: string, payTo: string) => {
      const [e] = await db
        .insert(schema.x402Endpoints)
        .values({
          resourceKey: `${host}/api`,
          resourceUrl: `https://${host}/api`,
          network: "eip155:8453",
          method: "GET",
          payTo,
          status: "active",
        })
        .returning();
      return e!;
    };
    const buy = async (endpointId: string, http: number | null, minutesAgo: number, body?: boolean) => {
      await db.insert(schema.x402L1Purchases).values({
        endpointId,
        status: "settled",
        httpStatusPaid: http,
        txHash: tx(),
        attemptedAt: new Date(Date.now() - minutesAgo * 60_000),
        network: "eip155:8453",
        spentUnits: "1000",
        amountUnits: "1000",
        settlementVerified: true,
        payer: `0x${"b".repeat(40)}`,
        ...(body !== undefined ? { payloadNonEmpty: body } : {}),
      });
    };
    return { db, schema, ep, buy };
  }

  test("/purchases: 202 と応答なしは deliveryRatePct の分母に入れず settledResultUnseenCount に数える", async () => {
    const { ep, buy } = await setup();
    const e = await ep("purchases-unseen.example", `0x${"1".repeat(40)}`);
    await buy(e.id, 200, 50, true);
    await buy(e.id, 202, 40);
    await buy(e.id, null, 30);
    await buy(e.id, 500, 20);
    const { getEndpointPurchases } = await import("@/lib/observatory/reader");
    const p = await getEndpointPurchases(e.id);
    assert.ok(p);
    assert.equal(p.settledResultUnseenCount, 2);
    assert.equal(p.deliveredCount, 1);
    assert.equal(p.deliveryRatePct, 50, "1 delivered / (4 settled - 2 unseen)");
  });

  test("noindex・sitemap: 見届けていない行だけの出品は「届かなかった出品」に入らない", async () => {
    const { db, ep, buy } = await setup();
    const onlyUnseen = await ep("only-unseen.example", `0x${"2".repeat(40)}`);
    await buy(onlyUnseen.id, 200, 50, true);
    await buy(onlyUnseen.id, 202, 40);
    await buy(onlyUnseen.id, null, 30);
    const failed = await ep("failed.example", `0x${"3".repeat(40)}`);
    await buy(failed.id, 500, 30);
    const { readEndpointsWithUndeliveredL1 } = await import("@/lib/sellers/reader");
    const set = await readEndpointsWithUndeliveredL1(db as never);
    assert.equal(set.has(onlyUnseen.id), false, "202 と応答なしは届かなかったに数えない");
    assert.equal(set.has(failed.id), true, "500 は届かなかった");
  });

  test("支払い先の宣言の索引: 最新が見届けていない行の host は残し、最新が 500 の host は落とす", async () => {
    const { db, schema, ep, buy } = await setup();
    const wallet = `0x${"4".repeat(40)}`;
    const unseen = await ep("latest-unseen.example", wallet);
    await buy(unseen.id, 202, 10);
    const noAnswer = await ep("latest-no-answer.example", wallet);
    await buy(noAnswer.id, null, 10);
    const failed = await ep("latest-failed.example", wallet);
    await buy(failed.id, 500, 10);
    await db.insert(schema.verifiedPayees).values({ wallet, name: "test", url: null, signature: "0xsig" });
    const { readHostsWithPayeeClaim } = await import("@/lib/sellers/reader");
    const hosts = await readHostsWithPayeeClaim(db as never);
    assert.equal(hosts.has("latest-unseen.example"), true, "202");
    assert.equal(hosts.has("latest-no-answer.example"), true, "応答なし");
    assert.equal(hosts.has("latest-failed.example"), false, "500");
  });

  test("取りに行って消えた（gone）・失敗した（failed）202 は届いたに数えず、結果未確認のまま（/purchases・ERC-8004 の材料）", async () => {
    const { db, schema, ep } = await setup();
    const e = await ep("async-gone-failed.example", `0x${"5".repeat(40)}`);
    const after = "2026-12-08T07:00:00.000Z"; // 規則 2026-12-08.2 の発効（06:00Z）より後の印
    const meta = (outcome: string, delivered: boolean, fetchedAt = after) => ({
      asyncResult: { fetchedAt, firstFetchedAt: fetchedAt, httpStatus: outcome === "gone" ? 404 : 200, bytes: 10, contentType: "application/json", attempts: 1, outcome, delivered, terminal: true },
    });
    let n = 0;
    const row202 = async (m: unknown) =>
      db.insert(schema.x402L1Purchases).values({
        endpointId: e.id,
        status: "settled",
        httpStatusPaid: 202,
        txHash: `0x${(0xa000 + ++n).toString(16).padStart(64, "0")}`,
        attemptedAt: new Date(Date.now() - n * 60_000),
        network: "eip155:8453",
        spentUnits: "1000",
        amountUnits: "1000",
        settlementVerified: true,
        payer: `0x${"b".repeat(40)}`,
        rawResponseMeta: m as never,
      });
    await row202(meta("gone", false));
    await row202(meta("failed", false));
    await row202(meta("delivered", true));
    await row202(meta("delivered", true, "2026-12-08T05:59:59.000Z")); // 発効より前の印は数えない
    const { sql } = await import("drizzle-orm");
    const { asyncResultDeliveredPredicate, settledResultUnseenPredicate, deliveredPredicate } = await import("@/lib/observatory/delivery");
    const res = await db.execute(
      sql.raw(
        `SELECT raw_response_meta->'asyncResult'->>'outcome' AS outcome, raw_response_meta->'asyncResult'->>'fetchedAt' AS fetched_at, ` +
          `(${asyncResultDeliveredPredicate("p")}) AS async_delivered, (${settledResultUnseenPredicate("p")}) AS unseen, (${deliveredPredicate("p")}) AS delivered ` +
          `FROM x402_l1_purchases p WHERE p.endpoint_id = '${e.id}' ORDER BY p.attempted_at DESC`,
      ),
    );
    const rows = ((res as unknown as { rows?: unknown[] }).rows ?? (res as unknown as unknown[])) as {
      outcome: string;
      fetched_at: string;
      async_delivered: boolean;
      unseen: boolean;
      delivered: boolean;
    }[];
    const by = (o: string, early = false) => rows.find((r) => r.outcome === o && (r.fetched_at < "2026-12-08T06" ) === early)!;
    for (const o of ["gone", "failed"]) {
      assert.equal(by(o).async_delivered, false, `${o}: 取りに行って届いたに数えない`);
      assert.equal(by(o).delivered, false, `${o}: delivered に入れない`);
      assert.equal(by(o).unseen, true, `${o}: 結果未確認のまま`);
    }
    assert.equal(by("delivered").delivered, true, "発効後に完了と読めた 202 は届いた");
    assert.equal(by("delivered", true).delivered, false, "発効より前の印は数えない");
    assert.equal(by("delivered", true).unseen, true);
    const { getEndpointPurchases } = await import("@/lib/observatory/reader");
    const p = await getEndpointPurchases(e.id);
    assert.ok(p);
    assert.equal(p.deliveredCount, 1);
    assert.equal(p.settledResultUnseenCount, 3, "gone・failed・発効前の印");
    assert.equal(p.deliveryRatePct, 100, "1 delivered / (4 settled - 3 unseen)");
    const { erc8004AsyncDelivered, deliveryOutcome } = await import("@/lib/observatory/erc8004-feedback");
    for (const o of ["gone", "failed"]) {
      const r = { attempted_at: new Date("2026-12-09T00:00:00Z"), async_result_delivered: by(o).async_delivered, status: "settled", http_status_paid: 202, tx_hash: `0x${"c".repeat(64)}`, network: "eip155:8453", payload_non_empty: null };
      assert.equal(erc8004AsyncDelivered(r), false, `${o}: ERC-8004 でも届いたにしない`);
      assert.notEqual(deliveryOutcome(r as never).outcome, "delivered", `${o}: ERC-8004 の結果は delivered でない`);
    }
  });
}
