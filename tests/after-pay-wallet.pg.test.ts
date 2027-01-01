// 財布の月の一覧と返金の根拠を、本物の Postgres の読み手（wallet-month-deps.ts）で確かめる。
//   1. 月（UTC）の中の行だけ、新しい順。前の月・別の財布の行は入らない。
//   2. 自社購入の settled 行だけが届いた／届いていない（202 の後に結果を取りに行き届いた行は届いた）。他人の払いは判定不能。
//      block_time が無い行は observed_at で月に入る。応答に source を出さない。
//   3. 盲検中の財布の行は出さない（settlementPayerPublic）。盲検中の自社購入は判定に使わない（publicPurchaseVisible）。
//   4. 畳まれた日の件数は counts_only に入る。
//   5. 返金の根拠: 判定不能の行で「届かなかった」と言い切らない。
// Run: createdb -h localhost vet402_test_wallet_receipts
//      npx drizzle-kit push --dialect postgresql --schema ./src/lib/db/schema.ts --url postgres://localhost/vet402_test_wallet_receipts --force
//      TEST_DATABASE_URL=postgres://localhost/vet402_test_wallet_receipts npx tsx --test --test-force-exit --test-concurrency=1 tests/after-pay-wallet.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("after-pay wallet month (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const BASE = "eip155:8453";
  const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
  const PAYER = "0x1111111111111111111111111111111111111111";
  const OTHER = "0x3333333333333333333333333333333333333333";
  const BLIND = "0x4444444444444444444444444444444444444444";
  const SELLER = "0x2222222222222222222222222222222222222222";
  const URL_A = "https://api.example.com/a";
  const EP = "00000000-0000-4000-8000-0000000000aa";
  const tx = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;
  const NOW = new Date();
  const NOT_DELIVERED_CLAIM = /\bwas not delivered\b|\bdid not deliver\b|\bfailed to deliver\b|\bnot delivered\b|\bnever delivered\b/i;

  async function seed() {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE settlements, settlement_daily, x402_l1_purchases, x402_endpoints RESTART IDENTITY CASCADE`);
    await db.execute(sql`
      INSERT INTO x402_endpoints (id, resource_key, resource_url, canonical_url, method, status)
      VALUES (${EP}::uuid, 'api.example.com/a', ${URL_A}, ${URL_A}, 'GET', 'active')`);
    // 今月の 1 日（UTC）から数時間ずつ。今日より前に収まるよう、今日が 1 日なら時刻を今より前に置く。
    const monthStart = new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth(), 1));
    // 月初の最初の 1 時間は、今より前に収まるよう間隔だけを縮める（同じ時刻に丸めると並び順が決まらない）。
    const unit = Math.min(60_000, (NOW.getTime() - monthStart.getTime()) / 61);
    const inMonth = (minutes: number) => new Date(monthStart.getTime() + minutes * unit).toISOString();
    const prevMonth = new Date(monthStart.getTime() - 3_600_000).toISOString();
    const s = (n: number, payer: string, at: string, source: string, endpoint: string | null) => sql`
      INSERT INTO settlements (chain, tx_hash, purchase_id, asset, amount, payer, payee, payer_id, payee_id, block_time, attribution, endpoint_id, source)
      VALUES (${BASE}, ${tx(n)}, ${`${BASE}:${tx(n)}`}, ${USDC}, '10000', ${payer}, ${SELLER}, ${`${BASE}:${payer}`}, ${`${BASE}:${SELLER}`},
              ${at}::timestamptz, 'confirmed', ${endpoint}::uuid, ${source})`;
    await db.execute(s(1, PAYER, inMonth(10), "l1_purchase", EP)); // 自社購入・届いた
    await db.execute(s(2, PAYER, inMonth(20), "l1_purchase", EP)); // 自社購入・5xx
    await db.execute(s(3, PAYER, inMonth(30), "payments_api", EP)); // 他人の払いと同じ扱い（判定不能）・source は応答に出さない
    await db.execute(s(8, PAYER, inMonth(32), "l1_purchase", EP)); // 自社購入・202 の後に結果を取りに行き届いた
    await db.execute(s(9, PAYER, inMonth(34), "l1_purchase", EP)); // 自社購入・202 のまま（判定不能）
    // block_time が無い行（observed_at は今）。索引の別の枝で読む。
    await db.execute(sql`
      INSERT INTO settlements (chain, tx_hash, purchase_id, asset, amount, payer, payee, payer_id, payee_id, attribution, endpoint_id, source)
      VALUES (${BASE}, ${tx(10)}, ${`${BASE}:${tx(10)}`}, ${USDC}, '10000', ${PAYER}, ${SELLER}, ${`${BASE}:${PAYER}`}, ${`${BASE}:${SELLER}`}, 'unmatched', NULL, 'chain_index')`);
    await db.execute(s(4, BLIND, inMonth(40), "l1_purchase", EP)); // 盲検中の自社購入 → 一覧にも判定にも出さない
    await db.execute(s(5, PAYER, prevMonth, "chain_index", EP)); // 前の月
    await db.execute(s(6, OTHER, inMonth(50), "chain_index", EP)); // 別の財布
    await db.execute(s(7, BLIND, inMonth(60), "chain_index", EP)); // 盲検中の財布
    const l1 = (n: number, payer: string, http: number, body: boolean, blind: boolean, meta: unknown = null) => sql`
      INSERT INTO x402_l1_purchases (endpoint_id, status, network, payer, tx_hash, http_status_paid, payload_non_empty, attempted_at, blind_until, raw_response_meta)
      VALUES (${EP}::uuid, 'settled', ${BASE}, ${payer}, ${tx(n)}, ${http}, ${body}, now() - interval '1 hour',
              ${blind ? sql`now() + interval '7 days'` : sql`NULL`}, ${meta === null ? null : JSON.stringify(meta)}::jsonb)`;
    await db.execute(l1(1, PAYER, 200, true, false));
    await db.execute(l1(2, PAYER, 502, false, false));
    await db.execute(l1(4, BLIND, 200, true, true)); // BLIND は盲検中の財布
    // 202 の後に結果の URL を取りに行き届いた印（規則 2026-12-08.2 の発効 06:00Z より後の fetchedAt）。
    await db.execute(l1(8, PAYER, 202, true, false, { asyncResult: { delivered: true, fetchedAt: "2026-12-08T07:00:00.000Z" } }));
    // 発効より前に取りに行った印は数えない（判定を遡って変えない）。
    await db.execute(l1(9, PAYER, 202, true, false, { asyncResult: { delivered: true, fetchedAt: "2026-12-08T05:00:00.000Z" } }));
    // 畳まれた日（tx なし）: 今月の 1 日に 3 件。
    await db.execute(sql`
      INSERT INTO settlement_daily (day, chain, payee_id, payer_id, wash_flag, source, attribution, endpoint_id, n, amount_sum)
      VALUES (${monthStart.toISOString().slice(0, 10)}::date, ${BASE}, ${`${BASE}:${SELLER}`}, ${`${BASE}:${PAYER}`}, 'none', 'chain_index', 'confirmed', ${EP}::uuid, 3, 30000)`);
    return db;
  }

  test("月の一覧: 本物の読み手で、月・財布・盲検の絞りと、届いた／届いていない／判定不能の内訳", async () => {
    const db = await seed();
    const { walletMonthReaders } = await import("@/lib/after-pay/wallet-month-deps");
    const { buildWalletMonth, parseMonth } = await import("@/lib/after-pay/wallet-month");
    const range = parseMonth(null, NOW);
    assert.ok(typeof range === "object");
    const deps = {
      ...walletMonthReaders(db),
      listingRecord: async () => null,
      retention: { rawDays: 30, dailyDays: 45 },
      now: () => NOW,
    };
    const res = await buildWalletMonth({ wallet: PAYER, networks: [BASE], payerIds: [`${BASE}:${PAYER}`], range, limit: 100 }, deps);
    assert.deepEqual(
      res.payments.map((p) => [p.tx, p.verdict]),
      [
        [tx(10), "undetermined"],
        [tx(9), "undetermined"],
        [tx(8), "delivered"],
        [tx(3), "undetermined"],
        [tx(2), "not_delivered"],
        [tx(1), "delivered"],
      ],
    );
    const ext = res.payments.find((p) => p.tx === tx(3))!;
    assert.equal(ext.verdict_reason, "vet402_did_not_see_this_response");
    assert.equal(ext.url, URL_A);
    assert.equal(ext.listing_record, "no_record_in_active_listings");
    assert.equal(res.payments.find((p) => p.tx === tx(9))!.verdict_detail, "http_202");
    assert.equal(JSON.stringify(res).includes("payments_api"), false, "source を応答に出さない");
    assert.deepEqual(
      { d: res.totals.delivered, n: res.totals.not_delivered, u: res.totals.undetermined, all: res.totals.payments },
      { d: 2, n: 1, u: 3, all: 6 },
    );
    assert.equal(res.totals.counts_only_payments, 3);
    assert.equal(res.totals.counts_only_days, 1);
    assert.deepEqual(res.totals.amount_by_asset, [{ network: BASE, asset: USDC, amount: "60000" }]);

    // 盲検中の財布の払いは、払った当人の財布の行でも、盲検が明けるまで出さない（/resolve と同じ規則）。
    const blind = await buildWalletMonth({ wallet: BLIND, networks: [BASE], payerIds: [`${BASE}:${BLIND}`], range, limit: 100 }, deps);
    assert.equal(blind.totals.payments, 0);
    assert.deepEqual(blind.payments, []);
  });

  test("返金の根拠: 本物の自社購入の読み手で、他人の払いは判定不能・自社の 5xx は not_delivered", async () => {
    const db = await seed();
    const { walletMonthReaders } = await import("@/lib/after-pay/wallet-month-deps");
    const { buildRefundBasis } = await import("@/lib/after-pay/wallet-month");
    const listing = {
      ref: {
        endpoint_id: "e".repeat(64),
        resource_id: "r".repeat(64),
        observatory_id: EP,
        canonical_url: URL_A,
        method: "GET",
        payee_id: `${BASE}:${SELLER}`,
        catalog_status: "listed" as const,
        first_seen: null,
        last_seen: null,
      },
      accepts: [{ network: BASE, pay_to: SELLER, asset: USDC }],
    };
    const depsFor = (n: number) => ({
      proof: async () => ({
        found: true,
        network: BASE,
        tx: tx(n),
        block: "1",
        from: PAYER,
        to: SELLER,
        asset: USDC,
        amount: "10000",
        status: "confirmed" as const,
        explorer: `https://basescan.org/tx/${tx(n)}`,
        as_of: NOW.toISOString(),
      }),
      listingsByUrl: async () => [listing],
      listingsByTx: async () => [listing],
      listingsByPayee: async () => [listing],
      delivery: async () => null,
      ownPurchases: walletMonthReaders(db).ownPurchases,
      now: () => NOW,
    });
    const ext = await buildRefundBasis({ network: BASE, transaction: tx(3), payer: PAYER, url: URL_A, method: "GET" }, depsFor(3));
    assert.equal(ext.payment.tx, tx(3));
    assert.equal(ext.payment.paid_to, SELLER);
    assert.equal(ext.listing.url, URL_A);
    assert.equal(ext.this_payment.verdict, "undetermined");
    assert.deepEqual(ext.evidence.map((e) => e.kind), ["chain_transaction"]);
    assert.doesNotMatch(ext.statement, NOT_DELIVERED_CLAIM);

    const hidden = await buildRefundBasis({ network: BASE, transaction: tx(4), payer: null, url: URL_A, method: "GET" }, depsFor(4));
    assert.equal(hidden.this_payment.verdict, "undetermined", "盲検中の自社購入は判定にも受領証にも使わない");
    assert.ok(!hidden.evidence.some((e) => e.kind === "vet402_purchase_receipt"));

    const ownMiss = await buildRefundBasis({ network: BASE, transaction: tx(2).toUpperCase().replace("0X", "0x"), payer: null, url: URL_A, method: "GET" }, depsFor(2));
    assert.equal(ownMiss.this_payment.verdict, "not_delivered");
    assert.equal(ownMiss.this_payment.http_status, 502);
    assert.ok(ownMiss.grounds.includes("vet402_saw_no_body_for_this_payment"));
    assert.ok(ownMiss.evidence.some((e) => e.kind === "vet402_purchase_receipt"));

    const fetched = await buildRefundBasis({ network: BASE, transaction: tx(8), payer: null, url: URL_A, method: "GET" }, depsFor(8));
    assert.equal(fetched.this_payment.verdict, "delivered", "202 の後に結果を取りに行き届いた自社購入");
    assert.equal(fetched.this_payment.reason, "vet402_paid_202_then_fetched_complete_result");
    assert.equal(fetched.this_payment.result_fetched_at, "2026-12-08T07:00:00.000Z");
    assert.match(fetched.statement, /answered 202 Accepted at .+, and vet402 later fetched the result URL and found the job complete with a result beyond status words at 2026-12-08T07:00:00\.000Z\./);
    assert.doesNotMatch(fetched.statement, /non-empty 2xx/);
    const stale = await buildRefundBasis({ network: BASE, transaction: tx(9), payer: null, url: URL_A, method: "GET" }, depsFor(9));
    assert.equal(stale.this_payment.verdict, "undetermined", "規則の発効より前に取りに行った印は数えない");
    assert.doesNotMatch(stale.statement, NOT_DELIVERED_CLAIM);
  });
}
