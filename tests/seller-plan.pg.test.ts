// 売り手枠を使い捨て Postgres で払う。facilitator は偽物で、チェーンには出さない。
// TEST_DATABASE_URL が要る。シェルには DATABASE_URL を置かない。このファイルの中だけで同じ URL を代入する。
// 台帳 x402_overage_payments は drizzle push が作る。売り手枠の表はこの試験が SQL を流す。
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";

import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { SELLER_PLAN_PG_LOCK, holdPgFileLock } from "./helpers/pg-file-lock";
import { applySellerPlanPgMigrations } from "./helpers/seller-plan-pg-migrate";

const TEST_DB = process.env.TEST_DATABASE_URL;
const DAY = 86_400_000;
const HOST = "shop.example";
const OTHER = "other.example";

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const SELLER_PAY_TO = "0x1234567890abcdef1234567890abcdef12345678";

type Endpoint = { method?: string; network?: string; asset?: string; price?: string; scheme?: string; path?: string };

/** 届ける側（測り直し）が買える listing を目録に入れる。extra で 1 つだけ条件を外す（監査 中A）。 */
async function buyableEndpoint(
  db: { execute(q: unknown): Promise<unknown> },
  sql: typeof import("drizzle-orm").sql,
  host: string,
  extra: Endpoint = {},
) {
  const path = extra.path ?? "pay";
  await db.execute(sql`
    INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset)
    VALUES (${`${host}/${path}`}, ${`${extra.scheme ?? "https"}://${host}/${path}`}, 'seller_plan_pg_test',
            ${extra.method ?? "GET"}, ${extra.network ?? "eip155:8453"}, ${SELLER_PAY_TO}, ${extra.price ?? "10000"},
            ${extra.asset ?? USDC})
  `);
}

if (!TEST_DB) {
  test("seller plan pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  let releaseLock: (() => Promise<void>) | null = null;
  before(async () => {
    releaseLock = await holdPgFileLock(TEST_DB, SELLER_PLAN_PG_LOCK);
  });
  after(async () => {
    await releaseLock?.();
  });

  test("prove, pay, replay, extend, refuse an unproven host, and count the week", async () => {
    applySellerPlanPgMigrations(TEST_DB);
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { rowsOf } = await import("@/lib/settlements/upsert");
    const { createPgSellerPlanStore } = await import("@/lib/billing/seller-plan-pg");
    const { handleSellerPlan, handleSellerPlanProof, handleSellerPlanProofConfirm } = await import("@/lib/billing/seller-plan-core");
    const { SELLER_PLAN_PATH, SELLER_PLAN_ROUTE, SELLER_PLAN_TIER_29, sellerPlanWellKnownUrl } = await import(
      "@/lib/billing/seller-plan-terms"
    );
    const { activeSellerPlanHosts } = await import("@/lib/billing/seller-plan-hosts");
    const { loadWeeklyPro } = await import("@/lib/api/weekly-pro-meter");
    const { addUtcWeeks, utcWeekStart } = await import("@/lib/api/keyless-week");
    const { payer, signAuthorization, headerFor, facilitatorFor, FakeBaseChain } = await import("./helpers/pro-usdc-fakes");
    const { paymentRequirements } = await import("@/lib/x402/base-usdc");
    const { PRO_USDC_PAY_TO } = await import("@/lib/billing/pro-usdc-plan");

    const db = getDb();
    assert.ok(db);
    const ledgerReady = rowsOf<{ present: string | null }>(
      await db.execute(sql`SELECT to_regclass('public.x402_overage_payments')::text AS present`),
    )[0];
    assert.ok(ledgerReady?.present, "x402_overage_payments is missing; drizzle push the disposable database first");
    // CI の db-tests は1つの DB を全部の pg 試験で共有する。ほかの試験が残した上限超えの支払い（overage）も
    // revenue_4w に入るので、絶対値 "0" ではなく「売り手枠の支払いで増えない」を見る（2026-12-14 CI で '6000' !== '0'）。
    const baselineWeek = await loadWeeklyPro(db, utcWeekStart(new Date()), addUtcWeeks(utcWeekStart(new Date()), 1));
    const baselineRevenue4w = baselineWeek.revenue_4w_atomic;

    const extra = [privateKeyToAccount(generatePrivateKey()), privateKeyToAccount(generatePrivateKey())];
    await db.execute(sql`DELETE FROM seller_plan_authorizations`);
    await db.execute(sql`DELETE FROM seller_plan_grants`);
    await db.execute(sql`DELETE FROM seller_plan_proofs`);
    await db.execute(sql`DELETE FROM seller_plan_challenges`);
    await db.execute(sql`DELETE FROM x402_overage_payments WHERE route = ${SELLER_PLAN_ROUTE}`);
    // 目録にある host だけが買える（監査 中6）。OTHER は証明していないので目録に入れても 403 のまま。
    await db.execute(sql`DELETE FROM x402_endpoints WHERE source = 'seller_plan_pg_test'`);
    for (const host of [HOST, OTHER]) await buyableEndpoint(db, sql, host);

    const chain = new FakeBaseChain(() => Math.floor(Date.now() / 1000));
    const settles: { key: string; request: number }[] = [];
    const pay = facilitatorFor(chain, { mode: "settled", calls: settles, request: 0 });
    let proofBody = "missing";
    const deps = {
      store: createPgSellerPlanStore(db),
      verifyPayment: pay.verifyPayment,
      settlePayment: pay.settlePayment,
      cdpConfigured: () => true as const,
      isOwnWallet: async () => false,
      resolver: null,
      nowMs: () => Date.now(),
      rateLimit: async (_key: string, limit: number) => ({ allowed: true, limit, remaining: limit, resetAt: 0 }),
      fetchImpl: async (url: string) => {
        assert.equal(url, sellerPlanWellKnownUrl(HOST));
        return new Response(proofBody);
      },
    };

    const post = (path: string, headers: Record<string, string> = {}) =>
      new NextRequest(`https://vet402.com${path}`, { method: "POST", headers });

    async function prove(host: string) {
      const issued = await handleSellerPlanProof(post("/api/v1/billing/seller-plan/proof"), deps, { host });
      assert.equal(issued.status, 200);
      const body = (await issued.json()) as { token: string };
      assert.match(body.token, /^[0-9a-f]{64}$/);
      proofBody = body.token;
      const confirmed = await handleSellerPlanProofConfirm(post("/api/v1/billing/seller-plan/proof/confirm"), deps, { host });
      assert.equal(confirmed.status, 200);
    }

    async function headerForPayer(nonce: Hex, account = payer) {
      const signed = await signAuthorization({
        nonce,
        validAfter: Math.floor(Date.now() / 1000) - 60,
        validBefore: Math.floor(Date.now() / 1000) + 600,
        value: SELLER_PLAN_TIER_29.amountAtomic,
        to: PRO_USDC_PAY_TO,
        account,
      });
      signed.payload.accepted = paymentRequirements({ amount: SELLER_PLAN_TIER_29.amountAtomic, payTo: PRO_USDC_PAY_TO });
      return headerFor(signed);
    }

    const ledgerCount = async () => {
      const row = rowsOf<{ n: string }>(
        await db.execute(sql`SELECT count(*)::text AS n FROM x402_overage_payments WHERE route = ${SELLER_PLAN_ROUTE}`),
      )[0];
      return Number(row?.n ?? 0);
    };

    await prove(HOST);
    const firstNonce = `0x${"11".repeat(32)}` as Hex;
    const firstHeader = await headerForPayer(firstNonce);
    const paid = await handleSellerPlan(post(`${SELLER_PLAN_PATH}?host=${HOST}`, { "PAYMENT-SIGNATURE": firstHeader }), deps);
    assert.equal(paid.status, 200);
    const paidBody = (await paid.json()) as { period_end: string; extended: boolean; renews: boolean; days: number };
    assert.equal(paidBody.extended, true);
    assert.equal(paidBody.renews, false);
    assert.equal(paidBody.days, 30);
    const firstEnd = Date.parse(paidBody.period_end);
    assert.ok(firstEnd - Date.now() > 29 * DAY && firstEnd - Date.now() < 31 * DAY);
    assert.equal(settles.length, 1);
    assert.equal(await ledgerCount(), 1);

    const replay = await handleSellerPlan(post(`${SELLER_PLAN_PATH}?host=${HOST}`, { "PAYMENT-SIGNATURE": firstHeader }), deps);
    assert.equal(replay.status, 200);
    const replayBody = (await replay.json()) as { period_end: string; extended: boolean };
    assert.equal(replayBody.extended, false);
    assert.equal(replayBody.period_end, paidBody.period_end);
    assert.equal(settles.length, 1);
    assert.equal(await ledgerCount(), 1);

    const secondNonce = `0x${"22".repeat(32)}` as Hex;
    const extended = await handleSellerPlan(
      post(`${SELLER_PLAN_PATH}?host=${HOST}`, { "PAYMENT-SIGNATURE": await headerForPayer(secondNonce) }),
      deps,
    );
    assert.equal(extended.status, 200);
    const extendedBody = (await extended.json()) as { period_end: string; extended: boolean };
    assert.equal(extendedBody.extended, true);
    const gap = Date.parse(extendedBody.period_end) - Date.parse(replayBody.period_end);
    assert.ok(Math.abs(gap - 30 * DAY) < 5000);
    assert.equal(await ledgerCount(), 2);

    const unproven = await handleSellerPlan(
      post(`${SELLER_PLAN_PATH}?host=${OTHER}`, { "PAYMENT-SIGNATURE": await headerForPayer(`0x${"33".repeat(32)}` as Hex) }),
      deps,
    );
    assert.equal(unproven.status, 403);
    assert.equal(unproven.headers.get("PAYMENT-REQUIRED"), null);
    assert.equal(((await unproven.json()) as { error: string; charged: boolean }).error, "host_not_proven");
    assert.equal(await ledgerCount(), 2);
    assert.equal(settles.length, 2);

    const hosts = await activeSellerPlanHosts(db);
    assert.equal(hosts.has(HOST), true);

    const weekStart = utcWeekStart(new Date());
    const weekEnd = addUtcWeeks(weekStart, 1);
    const hidden = await loadWeeklyPro(db, weekStart, weekEnd);
    assert.equal(hidden.seller_plan.external_new, "suppressed_lt3");
    assert.equal(hidden.seller_plan.own_new, 0);
    assert.equal(hidden.seller_plan.revenue_atomic.own, "0");
    assert.equal(hidden.revenue_4w_atomic, baselineRevenue4w);

    for (const [index, account] of extra.entries()) {
      const nonce = `0x${String(index + 7).padStart(2, "0")}${"ab".repeat(31)}` as Hex;
      const res = await handleSellerPlan(
        post(`${SELLER_PLAN_PATH}?host=${HOST}`, { "PAYMENT-SIGNATURE": await headerForPayer(nonce, account) }),
        deps,
      );
      assert.equal(res.status, 200);
    }
    assert.equal(await ledgerCount(), 4);
    const shown = await loadWeeklyPro(db, weekStart, weekEnd);
    assert.equal(shown.seller_plan.external_new, 4);
    assert.equal(shown.seller_plan.revenue_atomic.external, "116000000");
    assert.equal(shown.seller_plan.own_new, 0);
    assert.equal(shown.revenue_4w_atomic, baselineRevenue4w);

    const lostSettles: { key: string; request: number }[] = [];
    const lost = facilitatorFor(chain, { mode: "unknown_lost", calls: lostSettles, request: 0 });
    const lostDeps = { ...deps, verifyPayment: lost.verifyPayment, settlePayment: lost.settlePayment, resolver: null };
    const lostNonce = `0x${"55".repeat(32)}` as Hex;
    const lostHeader = await headerForPayer(lostNonce);
    const unknown = await handleSellerPlan(post(`${SELLER_PLAN_PATH}?host=${HOST}`, { "PAYMENT-SIGNATURE": lostHeader }), lostDeps);
    assert.equal(unknown.status, 503);
    assert.equal(((await unknown.json()) as { charged: string }).charged, "unknown");
    assert.equal(lostSettles.length, 1);
    assert.equal(await ledgerCount(), 4);
    const again = await handleSellerPlan(post(`${SELLER_PLAN_PATH}?host=${HOST}`, { "PAYMENT-SIGNATURE": lostHeader }), lostDeps);
    assert.notEqual(again.status, 200);
    assert.equal(lostSettles.length, 1);
    assert.equal(await ledgerCount(), 4);
    const resolved = await handleSellerPlan(
      post(`${SELLER_PLAN_PATH}?host=${HOST}`, { "PAYMENT-SIGNATURE": lostHeader }),
      { ...lostDeps, resolver: { resolve: async () => ({ kind: "settled" as const, tx: "0xabc" }) } },
    );
    assert.equal(resolved.status, 200);
    assert.equal(lostSettles.length, 1);
    assert.equal(await ledgerCount(), 5);
  });

  test("pg: open rows block a new signature, the cron grants the lost one, tokens are not overwritten, unlisted hosts are refused", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { rowsOf } = await import("@/lib/settlements/upsert");
    const { createPgSellerPlanStore } = await import("@/lib/billing/seller-plan-pg");
    const { handleSellerPlan, handleSellerPlanProof, handleSellerPlanProofConfirm } = await import("@/lib/billing/seller-plan-core");
    const { SELLER_PLAN_PATH, SELLER_PLAN_ROUTE, SELLER_PLAN_TIER_29, SELLER_PLAN_TIER_99 } = await import("@/lib/billing/seller-plan-terms");
    const { handleSellerPlanOpenCron } = await import("@/app/api/cron/seller-plan-open-rows/route");
    const { createProUsdcChainResolver } = await import("@/lib/billing/pro-usdc-chain-resolver");
    const { signAuthorization, headerFor, facilitatorFor, FakeBaseChain } = await import("./helpers/pro-usdc-fakes");
    const { paymentRequirements } = await import("@/lib/x402/base-usdc");
    const { PRO_USDC_PAY_TO } = await import("@/lib/billing/pro-usdc-plan");

    const db = getDb();
    assert.ok(db);
    const LOST = "lost.example";
    await db.execute(sql`DELETE FROM seller_plan_authorizations WHERE host IN (${LOST}, 'unlisted.example')`);
    await db.execute(sql`DELETE FROM seller_plan_grants WHERE host = ${LOST}`);
    await db.execute(sql`DELETE FROM seller_plan_proofs WHERE host IN (${LOST}, 'unlisted.example')`);
    await db.execute(sql`DELETE FROM seller_plan_challenges WHERE host IN (${LOST}, 'unlisted.example')`);
    await db.execute(sql`DELETE FROM x402_endpoints WHERE source = 'seller_plan_pg_test' AND resource_key = ${`${LOST}/pay`}`);
    await buyableEndpoint(db, sql, LOST);

    const chain = new FakeBaseChain(() => Math.floor(Date.now() / 1000));
    const settles: { key: string; request: number }[] = [];
    let mode: "unknown_executed" | "settled" = "unknown_executed";
    const pay = facilitatorFor(chain, { mode: () => mode, calls: settles, request: 0 });
    let proofBody = "missing";
    const store = createPgSellerPlanStore(db);
    const deps = {
      store,
      verifyPayment: pay.verifyPayment,
      settlePayment: pay.settlePayment,
      cdpConfigured: () => true as const,
      isOwnWallet: async () => false,
      resolver: null,
      nowMs: () => Date.now(),
      rateLimit: async (_key: string, limit: number) => ({ allowed: true, limit, remaining: limit, resetAt: 0 }),
      fetchImpl: async () => new Response(proofBody),
    };
    const post = (path: string, headers: Record<string, string> = {}) =>
      new NextRequest(`https://vet402.com${path}`, { method: "POST", headers });

    // 中5: 持ち主のトークンの後に他人が 3 回発行しても、持ち主のトークンで証明できる。
    const owner = (await (await handleSellerPlanProof(post("/p"), deps, { host: LOST })).json()) as { token: string };
    for (let i = 0; i < 3; i++) await handleSellerPlanProof(post("/p"), deps, { host: LOST });
    const live = rowsOf<{ n: string }>(
      await db.execute(sql`SELECT count(*)::text AS n FROM seller_plan_challenges WHERE host = ${LOST}`),
    )[0];
    assert.equal(live?.n, "4");
    proofBody = owner.token;
    const confirmed = await handleSellerPlanProofConfirm(post("/c"), deps, { host: LOST });
    assert.equal(confirmed.status, 200);

    // 中6: 証明していても、目録に無い host は 402 も出さない。
    await db.execute(sql`INSERT INTO seller_plan_proofs (host) VALUES ('unlisted.example') ON CONFLICT DO NOTHING`);
    const unlisted = await handleSellerPlan(post(`${SELLER_PLAN_PATH}?host=unlisted.example`), deps);
    assert.equal(unlisted.status, 404);
    assert.equal(((await unlisted.json()) as { error: string }).error, "host_not_listed");

    async function header(nonce: Hex, value: string) {
      const signed = await signAuthorization({
        nonce,
        validAfter: Math.floor(Date.now() / 1000) - 60,
        validBefore: Math.floor(Date.now() / 1000) + 600,
        value,
        to: PRO_USDC_PAY_TO,
      });
      signed.payload.accepted = paymentRequirements({ amount: value, payTo: PRO_USDC_PAY_TO });
      return headerFor(signed);
    }
    const ledgerFor = async () =>
      Number(
        rowsOf<{ n: string }>(
          await db.execute(sql`
            SELECT count(*)::text AS n FROM x402_overage_payments p
            JOIN seller_plan_authorizations a ON p.payment_key = a.network || ':' || a.payer || ':' || a.nonce
            WHERE a.host = ${LOST} AND p.route = ${SELLER_PLAN_ROUTE}
          `),
        )[0]?.n ?? 0,
      );

    // 高3: 29 の host に 99 は settle しない。
    const over = await handleSellerPlan(
      post(`${SELLER_PLAN_PATH}?host=${LOST}`, { "PAYMENT-SIGNATURE": await header(`0x${"c0".repeat(32)}` as Hex, SELLER_PLAN_TIER_99.amountAtomic) }),
      deps,
    );
    assert.equal(over.status, 402);
    assert.equal(settles.length, 0);

    // 高1: settle がチェーンで走ったが結果が失われた。新しい署名は settle しない。
    const n1 = `0x${"c1".repeat(32)}` as Hex;
    const first = await handleSellerPlan(
      post(`${SELLER_PLAN_PATH}?host=${LOST}`, { "PAYMENT-SIGNATURE": await header(n1, SELLER_PLAN_TIER_29.amountAtomic) }),
      deps,
    );
    assert.equal(first.status, 503);
    mode = "settled";
    const second = await handleSellerPlan(
      post(`${SELLER_PLAN_PATH}?host=${LOST}`, { "PAYMENT-SIGNATURE": await header(`0x${"c2".repeat(32)}` as Hex, SELLER_PLAN_TIER_29.amountAtomic) }),
      deps,
    );
    assert.equal(second.status, 409);
    assert.equal(settles.length, 1);
    assert.equal(await ledgerFor(), 0);

    const saved = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "seller-plan-pg-cron";
    try {
      const cron = await handleSellerPlanOpenCron(
        new NextRequest("https://vet402.com/api/cron/seller-plan-open-rows", { headers: { authorization: "Bearer seller-plan-pg-cron" } }),
        {
          store,
          resolver: createProUsdcChainResolver(chain),
          isOwnWallet: async () => false,
          acquireLease: async () => ({ acquired: true, release: async () => {} }),
        },
      );
      const body = (await cron.json()) as { settled: number; granted: number };
      assert.equal(cron.status, 200, JSON.stringify(body));
      assert.equal(body.settled, 1);
      assert.equal(body.granted, 1);
    } finally {
      if (saved === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = saved;
    }
    assert.equal(await ledgerFor(), 1);
    const grant = rowsOf<{ tier: string; amount: string; days: string }>(
      await db.execute(sql`
        SELECT tier, trim(to_char(amount_atomic, 'FM999999999999999999')) AS amount,
               round(extract(epoch FROM period_end - now()) / 86400)::text AS days
        FROM seller_plan_grants WHERE host = ${LOST}
      `),
    )[0];
    assert.deepEqual(grant, { tier: "29", amount: "29000000", days: "30" });
    // 再監査: 同じ host に別々の署名を同時に 2 本。部分一意索引が関所になり、settle は 1 回、もう 1 本は 409。
    // settle を遅らせて 2 本を重ねる（1 本目が終わってから 2 本目が来るのは正しい延長で、競合ではない）。
    const raceSettleCalls: { key: string; request: number }[] = [];
    let raceVerifies = 0;
    const slow = facilitatorFor(chain, { mode: "slow_settled", calls: raceSettleCalls, request: 0, slowMs: 300 });
    // verify も遅らせ、2 本とも「開いた行なし」を読んだ後で INSERT に来るようにする（関所が無ければ両方 settle する形）。
    const slowVerify = slow.verifyPayment!;
    const raceDeps = {
      ...deps,
      verifyPayment: async (...args: Parameters<typeof slowVerify>) => {
        raceVerifies += 1;
        await new Promise((r) => setTimeout(r, 200));
        return slowVerify(...args);
      },
      settlePayment: slow.settlePayment,
    };
    const raceLedger = await ledgerFor();
    const hA = await header(`0x${"d1".repeat(32)}` as Hex, SELLER_PLAN_TIER_29.amountAtomic);
    const hB = await header(`0x${"d2".repeat(32)}` as Hex, SELLER_PLAN_TIER_29.amountAtomic);
    const [ra, rb] = await Promise.all([
      handleSellerPlan(post(`${SELLER_PLAN_PATH}?host=${LOST}`, { "PAYMENT-SIGNATURE": hA }), raceDeps),
      handleSellerPlan(post(`${SELLER_PLAN_PATH}?host=${LOST}`, { "PAYMENT-SIGNATURE": hB }), raceDeps),
    ]);
    assert.deepEqual([ra.status, rb.status].sort(), [200, 409]);
    const refused = ra.status === 409 ? ra : rb;
    assert.equal(((await refused.json()) as { error: string }).error, "seller_plan_payment_open");
    assert.equal(raceSettleCalls.length, 1);
    assert.equal(raceVerifies, 1);
    assert.equal(await ledgerFor(), raceLedger + 1);
    const openNow = rowsOf<{ n: string }>(
      await db.execute(sql`SELECT count(*)::text AS n FROM seller_plan_authorizations WHERE host = ${LOST} AND state IN ('received', 'settling', 'pending')`),
    )[0];
    assert.equal(openNow?.n, "0");

    const mismatched = rowsOf<{ n: string }>(
      await db.execute(sql`
        SELECT count(*)::text AS n FROM seller_plan_authorizations
        WHERE (tier = '29' AND value_atomic <> 29000000) OR (tier = '99' AND value_atomic <> 99000000)
           OR (tier = '299' AND value_atomic <> 299000000)
      `),
    )[0];
    assert.equal(mismatched?.n, "0");
  });

  test("中A・中B pg: hosts the re-measure cannot buy are refused before any charge; another wallet's released row does not block", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { rowsOf } = await import("@/lib/settlements/upsert");
    const { createPgSellerPlanStore } = await import("@/lib/billing/seller-plan-pg");
    const { SELLER_PLAN_NOT_LISTED_DETAIL, handleSellerPlan } = await import("@/lib/billing/seller-plan-core");
    const { SELLER_PLAN_PATH, SELLER_PLAN_TIER_29 } = await import("@/lib/billing/seller-plan-terms");
    const { MAX_PER_PURCHASE_UNITS } = await import("@/lib/observatory/x402-payer");
    const { signAuthorization, headerFor, facilitatorFor, FakeBaseChain } = await import("./helpers/pro-usdc-fakes");
    const { paymentRequirements } = await import("@/lib/x402/base-usdc");
    const { PRO_USDC_PAY_TO } = await import("@/lib/billing/pro-usdc-plan");

    const db = getDb();
    assert.ok(db);
    const bad: Record<string, Endpoint> = {
      "post-only.example": { method: "POST" },
      "solana-only.example": { network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" },
      "two-dollar.example": { price: "2000000" },
      "http-only.example": { scheme: "http" },
      "over-ceiling.example": { price: (MAX_PER_PURCHASE_UNITS + 1n).toString() },
    };
    const good: Record<string, Endpoint> = {
      "buyable.example": {},
      "at-ceiling.example": { price: MAX_PER_PURCHASE_UNITS.toString() },
      "released-other.example": {},
    };
    const hosts = [...Object.keys(bad), ...Object.keys(good)];
    for (const host of hosts) {
      await db.execute(sql`DELETE FROM seller_plan_authorizations WHERE host = ${host}`);
      await db.execute(sql`DELETE FROM seller_plan_grants WHERE host = ${host}`);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE source = 'seller_plan_pg_test' AND resource_key LIKE ${`${host}/%`}`);
      await db.execute(sql`INSERT INTO seller_plan_proofs (host) VALUES (${host}) ON CONFLICT DO NOTHING`);
    }
    for (const [host, extra] of Object.entries({ ...bad, ...good })) await buyableEndpoint(db, sql, host, extra);
    // 買えない listing が他にあっても、買える listing が 1 つあれば枠は売る。
    await buyableEndpoint(db, sql, "buyable.example", { method: "POST", path: "post" });

    const chain = new FakeBaseChain(() => Math.floor(Date.now() / 1000));
    const settles: { key: string; request: number }[] = [];
    let modes: ("settled" | "failed" | "slow_settled")[] = ["settled"];
    let calls = 0;
    const pay = facilitatorFor(chain, { mode: () => modes[Math.min(calls++, modes.length - 1)]!, calls: settles, request: 0, slowMs: 300 });
    let verifies = 0;
    const deps = {
      store: createPgSellerPlanStore(db),
      verifyPayment: (async (...args: Parameters<NonNullable<typeof pay.verifyPayment>>) => {
        verifies++;
        return pay.verifyPayment!(...args);
      }) as typeof pay.verifyPayment,
      settlePayment: pay.settlePayment,
      cdpConfigured: () => true as const,
      isOwnWallet: async () => false,
      resolver: null,
      nowMs: () => Date.now(),
      rateLimit: async (_key: string, limit: number) => ({ allowed: true, limit, remaining: limit, resetAt: 0 }),
    };
    const post = (path: string, headers: Record<string, string> = {}) =>
      new NextRequest(`https://vet402.com${path}`, { method: "POST", headers });
    const header = async (nonce: Hex, account?: ReturnType<typeof privateKeyToAccount>) => {
      const signed = await signAuthorization({
        nonce,
        validAfter: Math.floor(Date.now() / 1000) - 60,
        validBefore: Math.floor(Date.now() / 1000) + 600,
        value: SELLER_PLAN_TIER_29.amountAtomic,
        to: PRO_USDC_PAY_TO,
        account,
      });
      signed.payload.accepted = paymentRequirements({ amount: SELLER_PLAN_TIER_29.amountAtomic, payTo: PRO_USDC_PAY_TO });
      return headerFor(signed);
    };

    // 中A: 4 種（POST だけ・Solana だけ・$2・http だけ）と上限 +1 は、値段も出さず、署名を送っても verify・settle しない。
    let i = 0;
    for (const host of Object.keys(bad)) {
      const quote = await handleSellerPlan(post(`${SELLER_PLAN_PATH}?host=${host}`), deps);
      assert.equal(quote.status, 404, host);
      assert.equal(quote.headers.get("PAYMENT-REQUIRED"), null, host);
      assert.deepEqual(await quote.json(), { error: "host_not_listed", charged: false, detail: SELLER_PLAN_NOT_LISTED_DETAIL });
      i++;
      const signed = await handleSellerPlan(
        post(`${SELLER_PLAN_PATH}?host=${host}`, { "PAYMENT-SIGNATURE": await header(`0x${i.toString(16).padStart(2, "0")}${"f0".repeat(31)}` as Hex) }),
        deps,
      );
      assert.equal(signed.status, 404, host);
      assert.equal(((await signed.json()) as { charged: boolean }).charged, false);
    }
    assert.equal(verifies, 0);
    assert.equal(settles.length, 0);
    const rowsForBad = rowsOf<{ n: string }>(
      await db.execute(sql`SELECT count(*)::text AS n FROM seller_plan_authorizations WHERE host IN (${sql.join(Object.keys(bad).map((h) => sql`${h}`), sql`, `)})`),
    )[0];
    assert.equal(rowsForBad?.n, "0");

    // 買える host（上限ちょうどを含む）は今までどおり 402 → 200。
    for (const [k, host] of ["buyable.example", "at-ceiling.example"].entries()) {
      const quote = await handleSellerPlan(post(`${SELLER_PLAN_PATH}?host=${host}`), deps);
      assert.equal(quote.status, 402, host);
      assert.ok(quote.headers.get("PAYMENT-REQUIRED"));
      const paid = await handleSellerPlan(
        post(`${SELLER_PLAN_PATH}?host=${host}`, { "PAYMENT-SIGNATURE": await header(`0x${"e0".repeat(31)}${String(k).padStart(2, "0")}` as Hex) }),
        deps,
      );
      assert.equal(paid.status, 200, host);
    }
    assert.equal(settles.length, 2);

    // 中B: 別の財布の released 行があっても、持ち主の新しい署名は通る。同じ財布の新しい nonce は止まる。
    const RO = "released-other.example";
    const stranger = privateKeyToAccount(generatePrivateKey());
    const second = privateKeyToAccount(generatePrivateKey());
    modes = ["failed", "settled"];
    calls = 0;
    const refused = await handleSellerPlan(post(`${SELLER_PLAN_PATH}?host=${RO}`, { "PAYMENT-SIGNATURE": await header(`0x${"b1".repeat(32)}` as Hex, stranger) }), deps);
    assert.equal(refused.status, 402);
    const state = rowsOf<{ state: string }>(await db.execute(sql`SELECT state FROM seller_plan_authorizations WHERE host = ${RO}`));
    assert.deepEqual(state.map((r) => r.state), ["released"]);
    const owner = await handleSellerPlan(post(`${SELLER_PLAN_PATH}?host=${RO}`, { "PAYMENT-SIGNATURE": await header(`0x${"b2".repeat(32)}` as Hex) }), deps);
    assert.equal(owner.status, 200, JSON.stringify(await owner.clone().json()));
    const same = await handleSellerPlan(post(`${SELLER_PLAN_PATH}?host=${RO}`, { "PAYMENT-SIGNATURE": await header(`0x${"b3".repeat(32)}` as Hex, stranger) }), deps);
    assert.equal(same.status, 409);
    assert.equal(((await same.json()) as { error: string }).error, "seller_plan_payment_open");
    assert.equal(settles.length, 4);

    // 中B: released が残ったまま、2 つの財布の新しい署名が同時に来ても settle は 1 本（開いた行の一意の索引）。
    modes = ["slow_settled"];
    calls = 0;
    const [ra, rb] = await Promise.all([
      handleSellerPlan(post(`${SELLER_PLAN_PATH}?host=${RO}`, { "PAYMENT-SIGNATURE": await header(`0x${"b4".repeat(32)}` as Hex) }), deps),
      handleSellerPlan(post(`${SELLER_PLAN_PATH}?host=${RO}`, { "PAYMENT-SIGNATURE": await header(`0x${"b5".repeat(32)}` as Hex, second) }), deps),
    ]);
    assert.deepEqual([ra.status, rb.status].sort(), [200, 409]);
    assert.equal(settles.length, 5);
    const settled = rowsOf<{ n: string }>(
      await db.execute(sql`SELECT count(*)::text AS n FROM seller_plan_authorizations WHERE host = ${RO} AND state = 'settled'`),
    )[0];
    assert.equal(settled?.n, "2");
  });

  test("新5・新6: readiness needs the open-row gate, and the SQL stops with a hint when a host has two open rows", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { sellerPlanSchemaReadyOn } = await import("@/lib/billing/seller-plan-handler");
    const db = getDb();
    assert.ok(db);
    const file = join(process.cwd(), "scripts/sql/2026-12-12-seller-plan.sql");
    applySellerPlanPgMigrations(TEST_DB);
    assert.equal(await sellerPlanSchemaReadyOn(db), true);

    // 新5: 関所の索引が無い表では払わせない（トランザクションの中で外して読み、戻す）。
    class Rollback extends Error {}
    await assert.rejects(
      db.transaction(async (tx) => {
        await tx.execute(sql`DROP INDEX seller_plan_authorizations_one_open_per_host`);
        assert.equal(await sellerPlanSchemaReadyOn(tx), false);
        throw new Rollback("rollback");
      }),
      Rollback,
    );
    assert.equal(await sellerPlanSchemaReadyOn(db), true);

    // 新6: 索引の無い古い表に、同じ host の開いた行が 2 つある。SQL は何も変えずに、理由と手順を出して止まる。
    const DUP = "dup-open.example";
    const row = (nonce: string) => sql`
      INSERT INTO seller_plan_authorizations (network, payer, nonce, auth_hash, host, state, pay_to, value_atomic, tier, valid_after, valid_before)
      VALUES ('eip155:8453', '0x3333333333333333333333333333333333333333', ${nonce}, 'h', ${DUP}, 'pending',
              '0x6777e11fb0a7917b8110b7dab9188aa3f6d23986', 29000000, '29', 0, 1)`;
    try {
      await db.execute(sql`DROP INDEX seller_plan_authorizations_one_open_per_host`);
      await db.execute(row(`0x${"e1".repeat(32)}`));
      await db.execute(row(`0x${"e2".repeat(32)}`));
      let stderr = "";
      try {
        execFileSync("psql", [TEST_DB, "-q", "-v", "ON_ERROR_STOP=1", "-f", file], { stdio: "pipe" });
        assert.fail("the SQL should stop");
      } catch (error) {
        stderr = String((error as { stderr?: Buffer }).stderr ?? "");
      }
      assert.match(stderr, /these hosts have more than one open payment row: dup-open\.example \(2\)/);
      assert.match(stderr, /HINT:\s+Nothing was changed\. Run the cron \/api\/cron\/seller-plan-open-rows/);
      const { rowsOf } = await import("@/lib/settlements/upsert");
      const gate = rowsOf<{ g: string | null }>(
        await db.execute(sql`SELECT to_regclass('public.seller_plan_authorizations_one_open_per_host')::text AS g`),
      );
      assert.equal(gate[0]?.g ?? null, null);
    } finally {
      await db.execute(sql`DELETE FROM seller_plan_authorizations WHERE host = ${DUP}`);
      execFileSync("psql", [TEST_DB, "-q", "-v", "ON_ERROR_STOP=1", "-f", file], { stdio: "pipe" });
    }
    assert.equal(await sellerPlanSchemaReadyOn(db), true);
  });

  test("pp12 deploy-order: without refused-nonces table headerless POST stays ready while browser signed POST is 503", async () => {
    const { execFileSync: execPsql } = await import("node:child_process");
    const { join: joinPath } = await import("node:path");
    applySellerPlanPgMigrations(TEST_DB);
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const {
      resetSellerPlanSchemaReadyForTest,
      sellerPlanBrowserRefusedNoncesReadyOn,
      sellerPlanSchemaReadyOn,
      handleSellerPlanHttp,
    } = await import("@/lib/billing/seller-plan-handler");
    const { SELLER_PLAN_BROWSER_PAY_HEADER } = await import("@/lib/billing/seller-plan-core");
    const { SELLER_PLAN_PATH } = await import("@/lib/billing/seller-plan-terms");
    const db = getDb();
    assert.ok(db);
    resetSellerPlanSchemaReadyForTest();
    try {
      await db.execute(sql`DROP TABLE IF EXISTS seller_plan_browser_refused_nonces`);
      assert.equal(await sellerPlanSchemaReadyOn(db), true);
      assert.equal(await sellerPlanBrowserRefusedNoncesReadyOn(db), false);
      const quote = await handleSellerPlanHttp(
        new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=shop.example`, { method: "POST" }),
      );
      assert.equal(quote.status, 402);
      const browser = await handleSellerPlanHttp(
        new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=shop.example`, {
          method: "POST",
          headers: { "PAYMENT-SIGNATURE": "opaque", [SELLER_PLAN_BROWSER_PAY_HEADER]: "1" },
        }),
      );
      const browserBody = await browser.json();
      assert.equal(browser.status, 503, JSON.stringify(browserBody));
      assert.equal(browserBody.error, "seller_plan_not_ready");
      assert.doesNotMatch(JSON.stringify(browserBody), /scripts\/sql\//);
    } finally {
      resetSellerPlanSchemaReadyForTest();
      execPsql(
        "psql",
        [TEST_DB, "-q", "-v", "ON_ERROR_STOP=1", "-f", joinPath(process.cwd(), "scripts/sql/2026-12-20-seller-plan-refused-nonces.sql")],
        { stdio: "pipe" },
      );
    }
  });
}
