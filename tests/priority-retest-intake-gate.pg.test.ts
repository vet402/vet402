// ============================================================
// 有料の優先測り直しの受け口 × settle の前の関所（2026-12-09 オーナー承認 ①②）。本物の Postgres・本物の候補 SQL・本物の関所
// （l1-runner.ts の priorityRetestPurchaseGate）。facilitator の verify / settle だけ偽物で、settle が呼ばれた回数を数える。ネットには出ない。
//   1. 停止スイッチ・日次の予算切れ・売り手ごとの上限・候補にならない掲載（冷却）では、署名つきの POST でも settle を呼ばず charged: false。
//   2. 条件が全部そろえば今までどおり settle して行ができる（最新の L0 が fail でも払う前には断らない: 申し込みの後に測り直す）。
//   3. 同じ URL の 2 つの同時の申し込みで settle は 1 回だけ（予約の行 + 部分一意索引 priority_retest_requests_open_uq）。
//   5. 売り手の上限の境（2026-12-09 監査 F1）: 当日の支出 = 上限 − 宣言額 + 1 で断り、= 上限 − 宣言額 で通る。
//   6. 判定の部品（実績のない売り手の関門・初回購入の枠）が読めなければ settle せずに 503・charged: false（2026-12-09 監査 N2）。
//   4. settle が断られたら予約は消える。予約のまま 15 分を過ぎた行は毎時の回が refused で閉じ、返金の一覧に「支払い未確認」で出る。
//
// Run: TEST_DATABASE_URL=postgres://localhost/<local test db> \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/priority-retest-intake-gate.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { privateKeyToAccount } from "viem/accounts";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("priority retest intake gate pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.PAID_CHECK_BASE_PAYTO = "0x1111111111111111111111111111111111111111";
  process.env.CDP_API_KEY_ID = "test-key-id";
  process.env.CDP_API_KEY_SECRET = "gwrAzv+S9djcR8qZOUYBHU2R899xB4LyjHEnyHjtWxhGheBgssJP6A3GwOglg5js82tCuMVU9L6sKxgJ1I0RQw==";
  process.env.OBSERVATORY_L1_ENABLED = "true";
  for (const k of ["L1_SELLER_DAILY_CAP_USD", "L1_DOMAIN_DAILY_CAP_USD", "OBSERVATORY_CELO_L1_ENABLED"]) delete process.env[k];

  const BASE = "eip155:8453";
  const LISTING = "https://gate-pg.example/api/q";
  const LISTING_PAY_TO = "0x4444444444444444444444444444444444444444";
  const OPERATOR = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266";
  const RECEIVER = process.env.PAID_CHECK_BASE_PAYTO;
  const payer = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");

  const rows = (raw: unknown) => (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];

  async function ctx() {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    return { db: getDb()!, sql };
  }

  /** 目録に載った Base の掲載 1 件（L0 pass）と、2 日前に settled の購入 1 行（通常 6 日の窓の内）。掲載の id を返す。 */
  async function seed(): Promise<string> {
    const { db, sql } = await ctx();
    const { syncCatalog } = await import("@/lib/observatory/catalog-sync");
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { parseCatalogItem } = await import("@/lib/observatory/catalog-source");
    const { BASE_USDC } = await import("@/lib/observatory/x402-payer");
    const { setSpendingHalt } = await import("@/lib/observatory/kill-switch");
    await db.execute(
      sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events, x402_payee_watchers, x402_l1_purchases, observed_purchases, runtime_flags`,
    );
    await db.execute(sql`TRUNCATE priority_retest_requests`);
    await db.execute(sql`DELETE FROM x402_overage_payments WHERE route = 'paid:priority-retest'`);
    await db.execute(sql`DELETE FROM ip_rate_limits`);
    await setSpendingHalt({ enabled: false, reason: "test start", updatedBy: "test" });
    const accept = { scheme: "exact", network: BASE, amount: "1000", asset: BASE_USDC, payTo: LISTING_PAY_TO, maxTimeoutSeconds: 120, extra: { name: "USD Coin", version: "2" } };
    const items = [
      parseCatalogItem({
        resource: LISTING,
        accepts: [accept],
        extensions: { bazaar: { info: { input: { method: "GET" } } } },
        quality: { l30DaysTotalCalls: 100, l30DaysUniquePayers: 10 },
      }),
    ];
    await syncCatalog({ fetchResult: { items, totalCount: 1, fetchedCount: 1, complete: true }, today: "2026-12-09" });
    const challenge = () =>
      new Response(JSON.stringify({ x402Version: 2, accepts: [accept] }), { status: 402, headers: { "content-type": "application/json" } });
    await runL0ProbeBatch({ limit: 10, concurrency: 1, fetchImpl: async () => challenge() });
    const id = String(rows(await db.execute(sql`SELECT id FROM x402_endpoints WHERE resource_url = ${LISTING}`))[0]!.id);
    await db.execute(sql`
      INSERT INTO x402_l1_purchases (endpoint_id, status, network, pay_to, payer, spent_units, attempted_at)
      VALUES (${id}::uuid, 'settled', ${BASE}, ${LISTING_PAY_TO}, ${OPERATOR}, '1000', now() - interval '2 days')`);
    return id;
  }

  async function signedPayment(nonceByte: string): Promise<string> {
    const { USDC, paymentRequirements } = await import("@/lib/x402/base-usdc");
    const nonce = `0x${nonceByte.repeat(32)}` as `0x${string}`;
    const now = BigInt(Math.floor(Date.now() / 1000));
    const auth = { from: payer.address, to: RECEIVER as `0x${string}`, value: "5000000", validAfter: (now - 60n).toString(), validBefore: (now + 120n).toString(), nonce };
    const signature = await payer.signTypedData({
      domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC as `0x${string}` },
      types: {
        TransferWithAuthorization: [
          { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
          { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
        ],
      },
      primaryType: "TransferWithAuthorization",
      message: { from: auth.from, to: auth.to, value: 5_000_000n, validAfter: BigInt(auth.validAfter), validBefore: BigInt(auth.validBefore), nonce },
    });
    return Buffer.from(JSON.stringify({ x402Version: 2, accepted: paymentRequirements({ amount: "5000000", payTo: RECEIVER }), payload: { signature, authorization: auth } })).toString("base64");
  }

  let ip = 0;
  function post(payment: string): NextRequest {
    ip++;
    return new NextRequest("https://vet402.com/api/v1/sellers/priority-retest", {
      method: "POST",
      body: JSON.stringify({ url: LISTING }),
      headers: { "content-type": "application/json", "x-forwarded-for": `203.0.113.${ip % 250}`, "PAYMENT-SIGNATURE": payment },
    });
  }

  /** verify と settle だけ偽物。settle の回数を数える。findListing・関所・DB は本物（既定のまま）。 */
  function facilitator(tx: string, opts: { verifyGate?: () => Promise<void>; settleFails?: boolean | string } = {}) {
    const calls = { verify: 0, settle: 0 };
    return {
      calls,
      deps: {
        verifyPayment: async () => {
          calls.verify++;
          await opts.verifyGate?.();
          return { isValid: true };
        },
        settlePayment: async () => {
          calls.settle++;
          if (opts.settleFails) return { kind: "failed" as const, result: { success: false, errorReason: opts.settleFails === true ? "insufficient_funds" : opts.settleFails, transaction: "" } };
          return { kind: "settled" as const, result: { success: true, transaction: tx, network: BASE, payer: payer.address } };
        },
        isOwnPayer: async () => false,
      },
    };
  }

  async function countRequests(): Promise<number> {
    const { db, sql } = await ctx();
    return rows(await db.execute(sql`SELECT 1 FROM priority_retest_requests`)).length;
  }

  test("refused before settle: kill switch, daily budget, seller cap and a cooled-down listing each answer charged false and never settle", async (t) => {
    const { handlePriorityRetest } = await import("@/lib/observatory/priority-retest-intake");
    const { setSpendingHalt } = await import("@/lib/observatory/kill-switch");
    const { sellerDailyCapUnits } = await import("@/lib/observatory/budget");
    const { db, sql } = await ctx();
    t.after(async () => {
      await setSpendingHalt({ enabled: false, reason: "test done", updatedBy: "test" });
    });

    const cases: { name: string; arrange: (endpointId: string) => Promise<void>; status: number; error: string }[] = [
      {
        name: "kill switch on",
        arrange: async () => {
          await setSpendingHalt({ enabled: true, reason: "test", updatedBy: "test" });
        },
        status: 503,
        error: "spending_halted",
      },
      {
        name: "daily budget already spent",
        arrange: async () => {
          const other = "00000000-0000-4000-8000-0000000000b1";
          await db.execute(sql`
            INSERT INTO x402_endpoints (id, resource_key, resource_url, canonical_url, method, status)
            VALUES (${other}::uuid, 'spent.example/x', 'https://spent.example/x', 'https://spent.example/x', 'GET', 'delisted')`);
          await db.execute(sql`
            INSERT INTO x402_l1_purchases (endpoint_id, status, network, pay_to, payer, spent_units, attempted_at)
            VALUES (${other}::uuid, 'settled', ${BASE}, '0x6666666666666666666666666666666666666666', ${OPERATOR}, '25000000', now())`);
        },
        status: 503,
        error: "purchase_budget_exhausted",
      },
      {
        name: "seller daily cap reached",
        arrange: async (endpointId) => {
          await db.execute(sql`
            INSERT INTO x402_l1_purchases (endpoint_id, status, network, pay_to, payer, spent_units, attempted_at)
            VALUES (${endpointId}::uuid, 'settled', ${BASE}, ${LISTING_PAY_TO}, ${OPERATOR}, ${sellerDailyCapUnits().toString()}, now())`);
        },
        status: 503,
        error: "seller_daily_cap_reached",
      },
      {
        name: "cooled down after 3 non-settling paid attempts (the runner's candidate SQL leaves it out)",
        arrange: async (endpointId) => {
          for (const h of [3, 2, 1]) {
            await db.execute(sql`
              INSERT INTO x402_l1_purchases (endpoint_id, status, network, pay_to, payer, spent_units, attempted_at)
              VALUES (${endpointId}::uuid, 'settle_failed', ${BASE}, ${LISTING_PAY_TO}, ${OPERATOR}, '0', now() - make_interval(hours => ${h}))`);
          }
        },
        status: 422,
        error: "listing_not_purchasable",
      },
    ];
    let n = 0;
    for (const c of cases) {
      await t.test(c.name, async () => {
        const endpointId = await seed();
        await c.arrange(endpointId);
        const f = facilitator(`0x${String(++n).repeat(64).slice(0, 64)}`);
        const res = await handlePriorityRetest(post(await signedPayment(`5${n}`)), f.deps);
        const body = (await res.json()) as { error?: string; charged?: unknown };
        assert.equal(res.status, c.status, c.name);
        assert.equal(body.error, c.error, c.name);
        assert.equal(body.charged, false, c.name);
        assert.equal(f.calls.settle, 0, `${c.name}: settle never called`);
        assert.equal(await countRequests(), 0, `${c.name}: no request row`);
      });
    }
  });

  test("seller cap boundary: spent = cap - price + 1 is refused before settle, spent = cap - price goes through", async (t) => {
    const { handlePriorityRetest } = await import("@/lib/observatory/priority-retest-intake");
    const { sellerDailyCapUnits } = await import("@/lib/observatory/budget");
    const { db, sql } = await ctx();
    const PRICE = 1000n; // the listing's declared amount (seed)
    const cap = sellerDailyCapUnits();
    let n = 0;
    for (const c of [
      { name: "cap - price + 1: one unit over", spent: cap - PRICE + 1n, status: 503, error: "seller_daily_cap_reached", settles: 0 },
      { name: "cap - price: exactly at the cap after this purchase", spent: cap - PRICE, status: 200, error: undefined, settles: 1 },
    ]) {
      await t.test(c.name, async () => {
        const endpointId = await seed();
        await db.execute(sql`
          INSERT INTO x402_l1_purchases (endpoint_id, status, network, pay_to, payer, spent_units, attempted_at)
          VALUES (${endpointId}::uuid, 'settled', ${BASE}, ${LISTING_PAY_TO}, ${OPERATOR}, ${c.spent.toString()}, now())`);
        const f = facilitator(`0x${"9".repeat(62)}${String(++n).padStart(2, "0")}`);
        const res = await handlePriorityRetest(post(await signedPayment(`a${n}`)), f.deps);
        const body = (await res.json()) as { error?: string; charged?: unknown };
        assert.equal(res.status, c.status, c.name);
        assert.equal(body.error, c.error, c.name);
        if (c.status !== 200) assert.equal(body.charged, false);
        assert.equal(f.calls.settle, c.settles, c.name);
      });
    }
  });

  test("a purchase check part that cannot be read: 503 temporarily_unavailable, charged false, settle never called", async (t) => {
    const { handlePriorityRetest } = await import("@/lib/observatory/priority-retest-intake");
    const { priorityRetestPurchaseGate } = await import("@/lib/observatory/l1-runner");
    let n = 0;
    for (const c of [
      { name: "the unproven-seller gate", parts: { loadUnprovenGate: async () => { throw new Error("pool table unreadable"); } } },
      { name: "the first-purchase quota", parts: { readFirstPurchaseQuota: async () => ({ firstPurchasesSelectable: false, censusFirstSelectable: false, readable: false }) } },
    ]) {
      await t.test(c.name, async () => {
        await seed();
        const f = facilitator(`0x${"8".repeat(62)}${String(++n).padStart(2, "0")}`);
        const orig = console.error;
        console.error = () => {};
        let res: Response;
        try {
          res = await handlePriorityRetest(post(await signedPayment(`b${n}`)), {
            ...f.deps,
            purchaseGate: (db, input) => priorityRetestPurchaseGate(db as never, input, c.parts as never),
          });
        } finally {
          console.error = orig;
        }
        const body = (await res.json()) as { error?: string; reason?: string; charged?: unknown };
        assert.equal(res.status, 503, c.name);
        assert.deepEqual({ error: body.error, reason: body.reason, charged: body.charged }, { error: "temporarily_unavailable", reason: "gate_unreadable", charged: false });
        assert.equal(f.calls.settle, 0);
        assert.equal(f.calls.verify, 1, "verify (balance and signature) runs before the heavy check since the 2026-12-09 proof audit");
        assert.equal(await countRequests(), 0);
      });
    }
    // The same listing with every part readable goes through (the refusal above is the unreadable part, not the listing).
    await seed();
    const ok = facilitator(`0x${"8".repeat(62)}99`);
    assert.equal((await handlePriorityRetest(post(await signedPayment("bf")), ok.deps)).status, 200);
  });

  test("everything in place: settles once and stores the request, also when the newest L0 failed (L0 is measured again after payment)", async () => {
    const { handlePriorityRetest } = await import("@/lib/observatory/priority-retest-intake");
    const { db, sql } = await ctx();
    const endpointId = await seed();
    await db.execute(sql`
      INSERT INTO x402_l0_probes (endpoint_id, method, verdict, probed_at) VALUES (${endpointId}::uuid, 'GET', 'fail', now())`);
    const tx = `0x${"a7".repeat(32)}`;
    const f = facilitator(tx);
    const res = await handlePriorityRetest(post(await signedPayment("61")), f.deps);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { id: string; payment: { status: string; transaction: string } };
    assert.deepEqual({ status: body.payment.status, transaction: body.payment.transaction }, { status: "settled", transaction: tx });
    assert.equal(f.calls.settle, 1);
    const reqs = rows(await db.execute(sql`SELECT id, payment_ref, status FROM priority_retest_requests`));
    assert.deepEqual(reqs.map((r) => ({ ...r })), [{ id: body.id, payment_ref: tx, status: "pending" }]);
    const pays = rows(await db.execute(sql`SELECT payer, amount_atomic, route FROM x402_overage_payments WHERE tx = ${tx}`));
    assert.deepEqual(pays.map((r) => ({ ...r })), [{ payer: payer.address, amount_atomic: "5000000", route: "paid:priority-retest" }]);
  });

  test("two simultaneous requests for one URL: settle runs once, the other answers 409 already_queued with charged false", async () => {
    const { handlePriorityRetest } = await import("@/lib/observatory/priority-retest-intake");
    const { db, sql } = await ctx();
    await seed();
    // 両方が verify まで来てから進める（どちらも「開いた申し込みが無い」を読んだ後で、同時に予約と settle へ向かう）。
    let arrived = 0;
    let open!: () => void;
    const bothArrived = new Promise<void>((resolve) => {
      open = resolve;
    });
    const verifyGate = async () => {
      arrived++;
      if (arrived === 2) open();
      await Promise.race([bothArrived, new Promise((r) => setTimeout(r, 3_000))]);
    };
    const calls = { settle: 0 };
    const deps = (tx: string) => {
      const f = facilitator(tx, { verifyGate });
      return {
        ...f.deps,
        settlePayment: async (...a: Parameters<typeof f.deps.settlePayment>) => {
          calls.settle++;
          return f.deps.settlePayment(...a);
        },
      };
    };
    const [a, b] = await Promise.all([
      handlePriorityRetest(post(await signedPayment("71")), deps(`0x${"b1".repeat(32)}`)),
      handlePriorityRetest(post(await signedPayment("72")), deps(`0x${"b2".repeat(32)}`)),
    ]);
    assert.equal(arrived, 2, "both requests reached verify");
    const statuses = [a.status, b.status].sort();
    assert.deepEqual(statuses, [200, 409]);
    const loser = a.status === 409 ? a : b;
    const loserBody = (await loser.json()) as { error: string; charged: unknown };
    assert.equal(loserBody.error, "already_queued");
    assert.equal(loserBody.charged, false);
    assert.equal(calls.settle, 1, "settle once");
    assert.equal(rows(await db.execute(sql`SELECT 1 FROM priority_retest_requests`)).length, 1);
    assert.equal(rows(await db.execute(sql`SELECT 1 FROM x402_overage_payments WHERE route = 'paid:priority-retest'`)).length, 1);
  });

  test("a refused settle releases the reservation, a stale reservation closes as refused and lists as an unconfirmed payment", async () => {
    const { handlePriorityRetest } = await import("@/lib/observatory/priority-retest-intake");
    const {
      runPriorityRetest,
      PRIORITY_RETEST_REFUNDS_SQL,
      PRIORITY_RETEST_REFUND_LOG_TAG,
      priorityRetestRefundRow,
      priorityRetestReservationRef,
      newPriorityRetestRequest,
      reservePriorityRetest,
    } = await import("@/lib/observatory/priority-retest");
    const { db, sql } = await ctx();
    await seed();

    // settle が断られた: 402・行は残らない・次の申し込みは通る。
    const failed = facilitator(`0x${"c1".repeat(32)}`, { settleFails: true });
    const res = await handlePriorityRetest(post(await signedPayment("81")), failed.deps);
    assert.equal(res.status, 402);
    assert.equal(((await res.json()) as { charged: unknown }).charged, false);
    assert.equal(failed.calls.settle, 1);
    assert.equal(await countRequests(), 0, "reservation released");
    // 2026-12-23 監査 高2 の横展開: 放送の後かもしれない失敗は「課金していない」と言わず、予約を残す。
    const lost = facilitator(`0x${"c4".repeat(32)}`, { settleFails: "invalid_exact_evm_transaction_failed" });
    const unsure = await handlePriorityRetest(post(await signedPayment("84")), lost.deps);
    const unsureBody = (await unsure.json()) as { charged: unknown; error: unknown };
    assert.notEqual(unsure.status, 402);
    assert.equal(unsureBody.charged, "unknown");
    assert.equal(unsureBody.error, "payment_unconfirmed");
    assert.equal(await countRequests(), 1);
    await db.execute(sql`UPDATE priority_retest_requests SET status = 'done'`);
    const ok = facilitator(`0x${"c2".repeat(32)}`);
    assert.equal((await handlePriorityRetest(post(await signedPayment("82")), ok.deps)).status, 200);
    await db.execute(sql`UPDATE priority_retest_requests SET status = 'done'`);

    // 予約のまま 20 分: 毎時の回は測らず refused で閉じ、知らせを 1 行出す。返金の一覧では「支払い未確認」。
    const r = newPriorityRetestRequest({ url: LISTING, payTo: LISTING_PAY_TO }, new Date(Date.now() - 20 * 60_000), "00000000-0000-4000-8000-0000000000c3");
    if (!r.ok) throw new Error(r.error);
    const ref = priorityRetestReservationRef(payer.address, `0x${"83".repeat(32)}`);
    assert.equal(await reservePriorityRetest(db, r.row, ref), "reserved");
    const probes: string[] = [];
    const lines: string[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => {
      lines.push(a.map(String).join(" "));
    };
    let out: Awaited<ReturnType<typeof runPriorityRetest>>;
    try {
      out = await runPriorityRetest({
        db,
        probe: async (t) => {
          probes.push(t.resourceUrl);
          return {} as never;
        },
        resolveEndpointId: async () => null,
        runBatch: async () => {
          throw new Error("must not buy");
        },
      });
    } finally {
      console.error = orig;
    }
    assert.deepEqual(out, { skipped: null, open: 0, l0Ran: 0, l0NotPass: 0, deferred: 0, l1Ran: 0, l1Bought: 0, refused: 1, expired: 0, refundNeeded: [r.row.id], late: [] });
    assert.deepEqual(probes, [], "a reservation is never measured");
    assert.equal(lines.filter((l) => l.includes(PRIORITY_RETEST_REFUND_LOG_TAG) && l.includes(`${r.row.id} closed as refused (payment_unconfirmed)`)).length, 1);

    // 返金の一覧: 予約のまま閉じた行（未確認）と、settle が済んで expired で閉じた行（確認済み・払った財布と額）。
    await db.execute(sql`UPDATE priority_retest_requests SET status = 'expired' WHERE payment_ref = ${`0x${"c2".repeat(32)}`}`);
    const list = rows(await db.execute(sql.raw(PRIORITY_RETEST_REFUNDS_SQL))).map((x) => priorityRetestRefundRow(x, "5000000"));
    const byId = new Map(list.map((x) => [x.id, x]));
    const stale = byId.get(r.row.id)!;
    assert.equal(stale.status, "refused");
    assert.equal(stale.paymentConfirmed, false);
    assert.equal(stale.payer, payer.address.toLowerCase());
    assert.equal(stale.amountAtomic, "5000000");
    assert.match(stale.reason, /stale reservation/);
    const settled = list.find((x) => x.paymentRef === `0x${"c2".repeat(32)}`)!;
    assert.equal(settled.status, "expired");
    assert.equal(settled.paymentConfirmed, true);
    assert.equal(settled.payer, payer.address);
    assert.equal(settled.amountAtomic, "5000000");
    assert.equal(new Date(settled.refundBy).getTime() - new Date(settled.requestedAt).getTime(), 7 * 24 * 3_600_000);
    assert.equal(list.length, 2);
  });

  test("audit 4・5: an unknown settle is never measured (refused, 502 payment_unconfirmed), the same signature cannot buy again after it is confirmed, and a stale reservation no longer blocks the listing", async () => {
    const { handlePriorityRetest } = await import("@/lib/observatory/priority-retest-intake");
    const { db, sql } = await ctx();
    await seed();
    const ok = facilitator(`0x${"7".repeat(62)}a1`);
    const sigC1 = await signedPayment("c1");
    assert.equal((await handlePriorityRetest(post(sigC1), ok.deps)).status, 200);
    await db.execute(sql`UPDATE priority_retest_requests SET status = 'done'`);
    // the same signature again, after its row is confirmed (payment_ref is now the tx): refused before settle
    const again = facilitator(`0x${"7".repeat(62)}a2`);
    const r2 = await handlePriorityRetest(post(sigC1), again.deps);
    assert.equal(r2.status, 409);
    assert.equal(((await r2.json()) as { error: string }).error, "payment_already_used");
    assert.equal(again.calls.settle, 0);
    // a new signature whose settle result is unknown: not measured
    const unknown = { ...ok.deps, settlePayment: async () => ({ kind: "unknown" as const, detail: "status 400" }) };
    const res = await handlePriorityRetest(post(await signedPayment("c2")), unknown as never);
    assert.equal(res.status, 502);
    const body = (await res.json()) as { error: string; charged: unknown; accepted: unknown };
    assert.deepEqual({ error: body.error, charged: body.charged, accepted: body.accepted }, { error: "payment_unconfirmed", charged: "unknown", accepted: false });
    const r = rows(await db.execute(sql`SELECT id::text AS id, status FROM priority_retest_requests WHERE payment_ref LIKE 'unknown:%'`)) as { id: string; status: string }[];
    assert.deepEqual(r.map((x) => x.status), ["refused"], "never measured with vet402's money");
    assert.equal((body as unknown as { id: string }).id, r[0]!.id, "audit r6 N3: the 502 carries the id of the refused row");
    // the same signature again: 409 says the earlier payment was unconfirmed, with the id to read (not a bare charged:false)
    const replay = facilitator(`0x${"7".repeat(62)}a4`);
    const rr = await handlePriorityRetest(post(await signedPayment("c2")), replay.deps);
    assert.equal(rr.status, 409);
    const rb = (await rr.json()) as Record<string, unknown>;
    assert.deepEqual({ error: rb.error, earlier: rb.earlier_payment, id: rb.id }, { error: "payment_already_used", earlier: "unconfirmed", id: r[0]!.id });
    assert.equal(replay.calls.settle, 0);

    // A reservation left 20 minutes ago (the intake died after reserving) is closed on the next POST, which goes through.
    await seed();
    await db.execute(sql`
      INSERT INTO priority_retest_requests (id, url, method, host, network, pay_to, requested_at, l0_due_at, l1_due_at, payment_ref, status)
      VALUES (gen_random_uuid(), ${LISTING}, 'GET', 'gate-pg.example', ${BASE}, ${LISTING_PAY_TO}, now() - interval '20 minutes', now(), now() + interval '1 day', 'reserved:0xdead:0x01', 'pending')
    `);
    const fresh = facilitator(`0x${"7".repeat(62)}a3`);
    assert.equal((await handlePriorityRetest(post(await signedPayment("c3")), fresh.deps)).status, 200);
    const stale = rows(await db.execute(sql`SELECT status FROM priority_retest_requests WHERE payment_ref = 'reserved:0xdead:0x01'`)) as { status: string }[];
    assert.equal(stale[0]!.status, "refused");
  });

  test("audit 5: 20 racing reservations of one signature for different listings: exactly one row, the rest payment_used (the id is the primary key)", async () => {
    const { reservePriorityRetest, priorityRetestSignatureId } = await import("@/lib/observatory/priority-retest");
    const { db, sql } = await ctx();
    await seed();
    const id = priorityRetestSignatureId("0xabc", "0x01", "test-secret");
    const now = new Date();
    const out = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        reservePriorityRetest(
          db as never,
          { id, url: `https://race-${i}.example/q`, method: "GET", host: `race-${i}.example`, network: BASE, payTo: LISTING_PAY_TO, requestedAt: now, l0DueAt: now, l1DueAt: now, l0DoneAt: null, l1DoneAt: null, status: "pending" } as never,
          "reserved:0xabc:0x01",
          "unknown:0xabc:0x01",
        ),
      ),
    );
    assert.equal(out.filter((o) => o === "reserved").length, 1, JSON.stringify(out));
    assert.equal(out.filter((o) => o === "payment_used").length, 19);
    assert.equal(rows(await db.execute(sql`SELECT 1 FROM priority_retest_requests WHERE id = ${id}::uuid`)).length, 1);
    assert.notEqual(priorityRetestSignatureId("0xabc", "0x01", "other-secret"), id, "the id needs the server secret");
    assert.equal(priorityRetestSignatureId("0xABC", "0x01", "test-secret"), id, "case of from and nonce does not matter");
  });
}
