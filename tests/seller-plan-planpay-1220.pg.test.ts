// vt_planpay_1220: browser duplicate grant race on Postgres (facilitator fakes).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import type { Hex } from "viem";

import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { SELLER_PLAN_PG_LOCK, holdPgFileLock } from "./helpers/pg-file-lock";
import { applySellerPlanPgMigrations } from "./helpers/seller-plan-pg-migrate";

const TEST_DB = process.env.TEST_DATABASE_URL;
const HOST = "planpay-1220.pg.invalid";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const SELLER_PAY_TO = "0x1234567890abcdef1234567890abcdef12345678";
const B_NONCE = (`0x${"f2".repeat(32)}` as Hex).toLowerCase();

if (!TEST_DB) {
  test("vt_planpay_1220 pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  const testDatabaseUrl = TEST_DB;
  process.env.DATABASE_URL = testDatabaseUrl;

  let releaseLock: (() => Promise<void>) | null = null;
  before(async () => {
    releaseLock = await holdPgFileLock(testDatabaseUrl, SELLER_PLAN_PG_LOCK);
  });
  after(async () => {
    await releaseLock?.();
  });

  async function restoreVerifyingStateSql() {
    const { execFileSync } = await import("node:child_process");
    const { join } = await import("node:path");
    execFileSync(
      "psql",
      [testDatabaseUrl, "-q", "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql/2026-12-12-seller-plan.sql")],
      { stdio: "pipe" },
    );
    applySellerPlanPgMigrations(testDatabaseUrl);
  }

  async function revertToPreVerifyingConstraint(db: { execute(q: unknown): Promise<unknown> }, sql: typeof import("drizzle-orm").sql) {
    await db.execute(sql`ALTER TABLE seller_plan_authorizations DROP CONSTRAINT IF EXISTS seller_plan_authorizations_state_check`);
    await db.execute(sql`
      ALTER TABLE seller_plan_authorizations
        ADD CONSTRAINT seller_plan_authorizations_state_check
        CHECK (state IN ('received', 'settling', 'pending', 'released', 'settled', 'failed'))
    `);
    await db.execute(sql`DROP INDEX IF EXISTS seller_plan_authorizations_one_open_per_host`);
    await db.execute(sql`
      CREATE UNIQUE INDEX seller_plan_authorizations_one_open_per_host
        ON seller_plan_authorizations (host) WHERE state IN ('received', 'settling', 'pending')
    `);
  }

  async function runPgRace(opts: { verifyingSql: boolean }) {
    applySellerPlanPgMigrations(TEST_DB!);
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { createPgSellerPlanStore } = await import("@/lib/billing/seller-plan-pg");
    const { handleSellerPlan, handleSellerPlanProof, handleSellerPlanProofConfirm, SELLER_PLAN_BROWSER_PAY_HEADER } =
      await import("@/lib/billing/seller-plan-core");
    const { SELLER_PLAN_PATH, SELLER_PLAN_ROUTE, SELLER_PLAN_TIER_29, sellerPlanWellKnownUrl } = await import(
      "@/lib/billing/seller-plan-terms"
    );
    const { signAuthorization, headerFor, facilitatorFor, FakeBaseChain, payer } = await import("./helpers/pro-usdc-fakes");
    const { paymentRequirements } = await import("@/lib/x402/base-usdc");
    const { PRO_USDC_PAY_TO } = await import("@/lib/billing/pro-usdc-plan");
    const { authorizationKey } = await import("@/lib/payments/core/identity");
    const { SELLER_PLAN_NETWORK } = await import("@/lib/billing/seller-plan-terms");

    const db = getDb();
    assert.ok(db);
    try {
      if (!opts.verifyingSql) await revertToPreVerifyingConstraint(db, sql);
      await db.execute(sql`DELETE FROM seller_plan_authorizations`);
      await db.execute(sql`DELETE FROM seller_plan_grants`);
      await db.execute(sql`DELETE FROM seller_plan_proofs`);
      await db.execute(sql`DELETE FROM seller_plan_challenges`);
      await db.execute(sql`DELETE FROM seller_plan_browser_refused_nonces`);
      await db.execute(sql`DELETE FROM x402_overage_payments WHERE route = ${SELLER_PLAN_ROUTE}`);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE source = 'seller_plan_pg_test'`);
      await db.execute(sql`
        INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset)
        VALUES (${`${HOST}/pay`}, ${`https://${HOST}/pay`}, 'seller_plan_pg_test', 'GET', 'eip155:8453', ${SELLER_PAY_TO}, '10000', ${USDC})
      `);

      const chain = new FakeBaseChain(() => Math.floor(Date.now() / 1000));
      const settles: { key: string; request: number }[] = [];
      const pay = facilitatorFor(chain, { mode: "slow_settled", calls: settles, request: 0, slowMs: 300 });
      const store = createPgSellerPlanStore(db);
      const insertBrowser = store.insertReceivedBrowser.bind(store);
      store.insertReceivedBrowser = async (row, payer, nowIso) => {
        if (row.nonce.toLowerCase() === B_NONCE) await new Promise((r) => setTimeout(r, 500));
        return insertBrowser(row, payer, nowIso);
      };
      let proofBody = "missing";
      const deps = {
        store,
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

      const issued = await handleSellerPlanProof(post("/api/v1/billing/seller-plan/proof"), deps, { host: HOST });
      proofBody = ((await issued.json()) as { token: string }).token;
      assert.equal((await handleSellerPlanProofConfirm(post("/api/v1/billing/seller-plan/proof/confirm"), deps, { host: HOST })).status, 200);

      async function headerForNonce(nonce: Hex) {
        const signed = await signAuthorization({
          nonce,
          validAfter: Math.floor(Date.now() / 1000) - 60,
          validBefore: Math.floor(Date.now() / 1000) + 600,
          value: SELLER_PLAN_TIER_29.amountAtomic,
          to: PRO_USDC_PAY_TO,
          account: payer,
        });
        signed.payload.accepted = paymentRequirements({ amount: SELLER_PLAN_TIER_29.amountAtomic, payTo: PRO_USDC_PAY_TO });
        return headerFor(signed);
      }

      const browserHeaders = { [SELLER_PLAN_BROWSER_PAY_HEADER]: "1" };
      const [ra, rb] = await Promise.all([
        handleSellerPlan(
          post(`${SELLER_PLAN_PATH}?host=${HOST}`, {
            "PAYMENT-SIGNATURE": await headerForNonce(`0x${"f1".repeat(32)}` as Hex),
            ...browserHeaders,
          }),
          deps,
        ),
        handleSellerPlan(
          post(`${SELLER_PLAN_PATH}?host=${HOST}`, {
            "PAYMENT-SIGNATURE": await headerForNonce(`0x${"f2".repeat(32)}` as Hex),
            ...browserHeaders,
          }),
          deps,
        ),
      ]);
      assert.equal(ra.status, 200, JSON.stringify(await ra.clone().json()));
      const rbBody = await rb.json();
      assert.equal(rbBody.charged, false);
      if (rb.status === 409) {
        assert.equal(rbBody.error, "seller_plan_payment_open", JSON.stringify(rbBody));
      } else {
        assert.equal(rb.status, 200, JSON.stringify(rbBody));
        assert.equal(rbBody.error, "seller_plan_already_paid", JSON.stringify(rbBody));
      }
      assert.equal(settles.length, 1);
      const keyB = authorizationKey(SELLER_PLAN_NETWORK, { from: payer.address, nonce: `0x${"f2".repeat(32)}` as Hex });
      assert.equal(await store.isBrowserRefusedAuthorization(keyB), true);
    } finally {
      if (!opts.verifyingSql) await restoreVerifyingStateSql();
    }
  }

  test("vt_planpay_1220 pg: after verifying-state SQL browser race does not settle twice", async () => {
    await runPgRace({ verifyingSql: true });
  });

  test("vt_planpay_1220 pg: before verifying-state SQL browser race does not settle twice", async () => {
    await runPgRace({ verifyingSql: false });
  });
}