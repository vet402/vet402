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
}
