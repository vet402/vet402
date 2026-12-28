// 2026-12-28 支払いの口の答えと後片付け（まとめ 2）: 見回りの順番と、売り手枠・カードの Checkout の関所を本物の Postgres で。
// Run: TEST_DATABASE_URL=postgres://localhost/vouch_test npx tsx --test tests/pay-bundle-2.pg.test.ts
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { PRO_USDC_PAY_TO } from "@/lib/billing/pro-usdc-plan";
import type { NewAuthorization, PaymentStore } from "@/lib/payments/core/store";
import type { SellerInsert } from "@/lib/billing/seller-plan-store";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { SELLER_PLAN_PG_LOCK, holdPgFileLock } from "./helpers/pg-file-lock";
import { applySellerPlanPgMigrations } from "./helpers/seller-plan-pg-migrate";

const TEST_DB = process.env.TEST_DATABASE_URL;
if (!TEST_DB) {
  test("pay bundle 2 pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  const hex = (bytes: number) => `0x${randomBytes(bytes).toString("hex")}`;
  const nowSec = () => Math.floor(Date.now() / 1000);
  const HOST = `bundle2-${randomBytes(4).toString("hex")}.pg.invalid`;
  const payers: string[] = [];
  let releaseLock: (() => Promise<void>) | null = null;
  let db: { execute(q: ReturnType<typeof sql>): Promise<unknown> };
  let store: PaymentStore;

  before(async () => {
    releaseLock = await holdPgFileLock(TEST_DB, SELLER_PLAN_PG_LOCK);
    applySellerPlanPgMigrations(TEST_DB);
    const { getDb } = await import("@/lib/db/client");
    const { createPgPaymentStore } = await import("@/lib/payments/core/store-pg");
    db = getDb() as never;
    store = createPgPaymentStore(db as never);
  });
  after(async () => {
    for (const payer of payers) await db.execute(sql`DELETE FROM payment_authorizations WHERE payer = ${payer}`).catch(() => {});
    await db.execute(sql`DELETE FROM seller_plan_authorizations WHERE host = ${HOST}`);
    await db.execute(sql`DELETE FROM seller_plan_grants WHERE host = ${HOST}`);
    await releaseLock?.();
  });

  const row = (over: Partial<NewAuthorization> = {}): NewAuthorization => {
    const payer = hex(20);
    payers.push(payer);
    return {
      network: "eip155:8453", payer, nonce: hex(32), authHash: hex(32), payTo: hex(20), asset: hex(20), valueAtomic: "10000",
      validAfter: 0, validBefore: nowSec() + 600, product: "paid_check", bindingKind: "target", bindingValue: "https://a.example/", facilitator: "cdp", ...over,
    };
  };

  test("the sweep reads paid find rows, and a row that was read goes behind the rows that were not", async () => {
    const mine = [row(), row({ product: "paid_find" }), row()];
    for (const r of mine) assert.equal(await store.insertReceived(r), true);
    const order = async () => (await store.listPaidCheckRowsToResolve(100_000)).filter((r) => mine.some((m) => m.nonce === r.nonce)).map((r) => r.nonce);
    assert.deepEqual(await order(), mine.map((r) => r.nonce));
    assert.equal(await store.markChainChecked(mine[0]!), true);
    assert.deepEqual(await order(), [mine[1]!, mine[2]!, mine[0]!].map((r) => r.nonce));
    assert.equal(await store.markChainChecked(mine[1]!), true);
    assert.deepEqual(await order(), [mine[2]!, mine[0]!, mine[1]!].map((r) => r.nonce));
    // 印は状態を変えない。閉じた行には付かない。
    assert.equal((await store.get(mine[0]!))?.state, "received");
    const closed = row();
    await store.insertReceived(closed);
    await db.execute(sql`UPDATE payment_authorizations SET state = 'failed', failure_reason = 'expired_unused', failed_at = now() WHERE nonce = ${closed.nonce}`);
    assert.equal(await store.markChainChecked(closed), false);
  });

  test("a card checkout sees the USDC payment that is recorded and not sent yet, for this account", async () => {
    const account = `acct-${randomBytes(6).toString("hex")}`;
    assert.equal(await store.proPaymentInFlight(account), false);
    const pro = row({ product: "pro_usdc", bindingKind: "account", bindingValue: account });
    assert.equal(await store.insertReceived(pro), true);
    assert.equal(await store.proPaymentInFlight(account), true);
    assert.equal(await store.proPaymentInFlight(`${account}-other`), false);
  });

  test("seller plan: no second row while a settled payment waits for its grant; after the grant it is open again", async () => {
    const { createPgSellerPlanStore } = await import("@/lib/billing/seller-plan-pg");
    const plans = createPgSellerPlanStore(db as never);
    const plan = (): SellerInsert => ({
      network: "eip155:8453", payer: hex(20), nonce: hex(32), authHash: hex(32), host: HOST, payTo: PRO_USDC_PAY_TO.toLowerCase(), valueAtomic: "29000000", tier: "29",
      validAfter: 0, validBefore: nowSec() + 600,
    });
    const paid = plan();
    const nowIso = new Date().toISOString();
    assert.equal(await plans.insertReceived(paid), true);
    await plans.markVerified(paid);
    assert.equal(await plans.markSettling(paid), true);
    assert.equal(await plans.finishSettled(paid, hex(32), null as never, false), true);

    assert.equal(await plans.insertReceived(plan()), false, "API");
    const page = plan();
    assert.deepEqual(await plans.insertReceivedBrowser(page, page.payer, nowIso), { kind: "not_inserted" }, "page");
    const many = await Promise.all(Array.from({ length: 6 }, () => plans.insertReceived(plan())));
    assert.deepEqual(many, Array(6).fill(false), "at the same time");
    // 払い手を問わず、その行が先頭で返る。
    const [open, ...rest] = await plans.openRowsForHost(HOST, hex(20), nowSec(), 5);
    assert.deepEqual([open?.nonce, open?.state, rest.length], [paid.nonce, "settled", 0]);

    // 前の支払いの確定がまだ commit されていない間に、2 つ目の行を入れる。行は入るが、送る直前の文で止まる。
    const { default: postgres } = await import("postgres");
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const host2 = `two-${HOST}`;
    const conn = postgres(TEST_DB, { max: 1 });
    try {
      const a = createPgSellerPlanStore(drizzle(conn) as never);
      const [one, two] = [{ ...plan(), host: host2 }, { ...plan(), host: host2 }];
      await a.insertReceived(one);
      await a.markVerified(one);
      assert.equal(await a.markSettling(one), true);
      await conn`BEGIN`;
      assert.equal(await a.finishSettled(one, hex(32), null as never, false), true);
      const inserting = plans.insertReceived(two);
      await new Promise((r) => setTimeout(r, 300));
      await conn`COMMIT`;
      assert.equal(await inserting, true, "the insert waited for the first payment and did not see it");
      await plans.markVerified(two);
      assert.equal(await plans.markSettling(two), false, "not sent");
      assert.equal(await plans.releaseUnsent(two, "earlier_payment_first"), true);
      assert.equal(await plans.releaseUnsent(one, "x"), false);
      await plans.grantIfNeeded(one, nowIso, 30);
      assert.equal(await plans.markSettling(two), false, "a released row is never sent");
    } finally {
      await conn`DELETE FROM seller_plan_authorizations WHERE host = ${host2}`;
      await conn`DELETE FROM seller_plan_grants WHERE host = ${host2}`;
      await conn.end();
    }

    const grants = await Promise.all([1, 2, 3].map(() => plans.grantIfNeeded(paid, nowIso, 30)));
    assert.equal(grants.filter((g) => g?.extended).length, 1, "one grant");
    assert.deepEqual(await plans.openRowsForHost(HOST, hex(20), nowSec(), 5), []);
    assert.equal(await plans.insertReceived(plan()), true, "a renewal is open again");
  });
}
