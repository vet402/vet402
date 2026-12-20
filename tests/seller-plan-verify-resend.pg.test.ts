// 検証中の同じ署名の再送を使い捨て Postgres で見る。facilitator は偽物。
// TEST_DATABASE_URL が要る。シェルには DATABASE_URL を置かない。
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import type { Hex } from "viem";

import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { SELLER_PLAN_PG_LOCK, holdPgFileLock } from "./helpers/pg-file-lock";
import { applySellerPlanPgMigrations } from "./helpers/seller-plan-pg-migrate";

const TEST_DB = process.env.TEST_DATABASE_URL;
const HOST = "shop.example";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const SELLER_PAY_TO = "0x1234567890abcdef1234567890abcdef12345678";

if (!TEST_DB) {
  test("seller plan verify-resend pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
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

  test("pg: same signature resent during delayed verify does not claim or settle; invalid stays failed; valid settles once", async () => {
    applySellerPlanPgMigrations(TEST_DB);
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { rowsOf } = await import("@/lib/settlements/upsert");
    const { createPgSellerPlanStore } = await import("@/lib/billing/seller-plan-pg");
    const { handleSellerPlan, handleSellerPlanProof, handleSellerPlanProofConfirm } = await import("@/lib/billing/seller-plan-core");
    const { SELLER_PLAN_PATH, SELLER_PLAN_ROUTE, SELLER_PLAN_TIER_29, sellerPlanWellKnownUrl } = await import(
      "@/lib/billing/seller-plan-terms"
    );
    const { signAuthorization, headerFor, facilitatorFor, FakeBaseChain } = await import("./helpers/pro-usdc-fakes");
    const { paymentRequirements } = await import("@/lib/x402/base-usdc");
    const { PRO_USDC_PAY_TO } = await import("@/lib/billing/pro-usdc-plan");
    const { authorizationKey } = await import("@/lib/payments/core/identity");
    const { SELLER_PLAN_NETWORK } = await import("@/lib/billing/seller-plan-terms");
    const { payer } = await import("./helpers/pro-usdc-fakes");

    const db = getDb();
    assert.ok(db);
    await db.execute(sql`DELETE FROM seller_plan_authorizations`);
    await db.execute(sql`DELETE FROM seller_plan_grants`);
    await db.execute(sql`DELETE FROM seller_plan_proofs`);
    await db.execute(sql`DELETE FROM seller_plan_challenges`);
    await db.execute(sql`DELETE FROM x402_overage_payments WHERE route = ${SELLER_PLAN_ROUTE}`);
    await db.execute(sql`DELETE FROM x402_endpoints WHERE source = 'seller_plan_pg_test'`);
    await db.execute(sql`
      INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset)
      VALUES (${`${HOST}/pay`}, ${`https://${HOST}/pay`}, 'seller_plan_pg_test', 'GET', 'eip155:8453', ${SELLER_PAY_TO}, '10000', ${USDC})
    `);

    const chain = new FakeBaseChain(() => Math.floor(Date.now() / 1000));
    const store = createPgSellerPlanStore(db);
    let proofBody = "missing";
    const post = (path: string, headers: Record<string, string> = {}) =>
      new NextRequest(`https://vet402.com${path}`, { method: "POST", headers });

    async function prove() {
      const deps = {
        store,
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
      const issued = await handleSellerPlanProof(post("/api/v1/billing/seller-plan/proof"), deps, { host: HOST });
      assert.equal(issued.status, 200);
      proofBody = ((await issued.json()) as { token: string }).token;
      const confirmed = await handleSellerPlanProofConfirm(post("/api/v1/billing/seller-plan/proof/confirm"), deps, { host: HOST });
      assert.equal(confirmed.status, 200);
    }

    async function headerForNonce(nonce: Hex) {
      const signed = await signAuthorization({
        nonce,
        validAfter: Math.floor(Date.now() / 1000) - 60,
        validBefore: Math.floor(Date.now() / 1000) + 600,
        value: SELLER_PLAN_TIER_29.amountAtomic,
        to: PRO_USDC_PAY_TO,
      });
      signed.payload.accepted = paymentRequirements({ amount: SELLER_PLAN_TIER_29.amountAtomic, payTo: PRO_USDC_PAY_TO });
      return headerFor(signed);
    }

    function deferred<T>() {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    }

    await prove();

    async function runCase(opts: { nonce: Hex; valid: boolean }) {
      assert.ok(db);
      await db.execute(sql`DELETE FROM seller_plan_authorizations WHERE host = ${HOST}`);
      await db.execute(sql`DELETE FROM seller_plan_grants WHERE host = ${HOST}`);
      await db.execute(sql`DELETE FROM x402_overage_payments WHERE route = ${SELLER_PLAN_ROUTE}`);
      const settles: { key: string; request: number }[] = [];
      const pay = facilitatorFor(chain, { mode: "settled", calls: settles, request: 0 });
      const verifyHold = deferred<void>();
      const verifyStarted = deferred<void>();
      let claimCalls = 0;
      const originalMarkSettling = store.markSettling.bind(store);
      store.markSettling = async (k) => {
        claimCalls += 1;
        return originalMarkSettling(k);
      };
      const deps = {
        store,
        verifyPayment: async (...args: Parameters<NonNullable<typeof pay.verifyPayment>>) => {
          verifyStarted.resolve();
          await verifyHold.promise;
          if (!opts.valid) return { isValid: false, invalidReason: "payment_invalid" };
          return pay.verifyPayment!(...args);
        },
        settlePayment: pay.settlePayment,
        cdpConfigured: () => true as const,
        isOwnWallet: async () => false,
        resolver: null,
        nowMs: () => Date.now(),
        rateLimit: async (_key: string, limit: number) => ({ allowed: true, limit, remaining: limit, resetAt: 0 }),
      };
      const header = await headerForNonce(opts.nonce);
      const first = handleSellerPlan(post(`${SELLER_PLAN_PATH}?host=${HOST}`, { "PAYMENT-SIGNATURE": header }), deps);
      await verifyStarted.promise;
      const key = authorizationKey(SELLER_PLAN_NETWORK, { from: payer.address, nonce: opts.nonce });
      const mid = await store.get(key);
      assert.equal(mid?.state, "verifying");
      const second = await handleSellerPlan(post(`${SELLER_PLAN_PATH}?host=${HOST}`, { "PAYMENT-SIGNATURE": header }), deps);
      const secondBody = (await second.json()) as Record<string, unknown>;
      assert.equal(second.status, 202, JSON.stringify(secondBody));
      assert.equal(secondBody.charged, "unknown");
      assert.equal(claimCalls, 0, "claimAndSettle must not run on the in-flight resend");
      assert.equal(settles.length, 0, "facilitator settle must not run on the in-flight resend");
      verifyHold.resolve();
      const firstRes = await first;
      store.markSettling = originalMarkSettling;
      return { firstRes, claimCalls, settles, key };
    }

    const invalid = await runCase({ nonce: `0x${"b1".repeat(32)}` as Hex, valid: false });
    assert.equal(invalid.firstRes.status, 402, JSON.stringify(await invalid.firstRes.clone().json()));
    assert.equal((await store.get(invalid.key))?.state, "failed");
    assert.equal(invalid.claimCalls, 0);
    assert.equal(invalid.settles.length, 0);

    const valid = await runCase({ nonce: `0x${"b2".repeat(32)}` as Hex, valid: true });
    assert.equal(valid.firstRes.status, 200, JSON.stringify(await valid.firstRes.clone().json()));
    assert.equal(valid.claimCalls, 1);
    assert.equal(valid.settles.length, 1);
    const ledger = rowsOf<{ n: string }>(
      await db.execute(sql`SELECT count(*)::text AS n FROM x402_overage_payments WHERE route = ${SELLER_PLAN_ROUTE}`),
    )[0];
    assert.equal(ledger?.n, "1");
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

  test("pg: without verifying-state SQL, same-signature resend during verify does not settle and creates no received row first", async () => {
    applySellerPlanPgMigrations(TEST_DB);
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { createPgSellerPlanStore } = await import("@/lib/billing/seller-plan-pg");
    const { handleSellerPlan, handleSellerPlanProof, handleSellerPlanProofConfirm } = await import("@/lib/billing/seller-plan-core");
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
      await revertToPreVerifyingConstraint(db, sql);
      await db.execute(sql`DELETE FROM seller_plan_authorizations`);
      await db.execute(sql`DELETE FROM seller_plan_grants`);
      await db.execute(sql`DELETE FROM seller_plan_proofs`);
      await db.execute(sql`DELETE FROM seller_plan_challenges`);
      await db.execute(sql`DELETE FROM x402_overage_payments WHERE route = ${SELLER_PLAN_ROUTE}`);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE source = 'seller_plan_pg_test'`);
      await db.execute(sql`
        INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset)
        VALUES (${`${HOST}/pay`}, ${`https://${HOST}/pay`}, 'seller_plan_pg_test', 'GET', 'eip155:8453', ${SELLER_PAY_TO}, '10000', ${USDC})
      `);

      const chain = new FakeBaseChain(() => Math.floor(Date.now() / 1000));
      const settles: { key: string; request: number }[] = [];
      const pay = facilitatorFor(chain, { mode: "settled", calls: settles, request: 0 });
      const store = createPgSellerPlanStore(db);
      let proofBody = "missing";
      const verifyHold = (() => {
        let resolve!: () => void;
        const promise = new Promise<void>((r) => {
          resolve = r;
        });
        return { promise, resolve };
      })();
      const verifyStarted = (() => {
        let resolve!: () => void;
        const promise = new Promise<void>((r) => {
          resolve = r;
        });
        return { promise, resolve };
      })();
      let claimCalls = 0;
      const originalMarkSettling = store.markSettling.bind(store);
      store.markSettling = async (k) => {
        claimCalls += 1;
        return originalMarkSettling(k);
      };
      const deps = {
        store,
        verifyPayment: async (...args: Parameters<NonNullable<typeof pay.verifyPayment>>) => {
          verifyStarted.resolve();
          await verifyHold.promise;
          return pay.verifyPayment!(...args);
        },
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

      const nonce = `0x${"d4".repeat(32)}` as Hex;
      const signed = await signAuthorization({
        nonce,
        validAfter: Math.floor(Date.now() / 1000) - 60,
        validBefore: Math.floor(Date.now() / 1000) + 600,
        value: SELLER_PLAN_TIER_29.amountAtomic,
        to: PRO_USDC_PAY_TO,
        account: payer,
      });
      signed.payload.accepted = paymentRequirements({ amount: SELLER_PLAN_TIER_29.amountAtomic, payTo: PRO_USDC_PAY_TO });
      const header = headerFor(signed);
      const first = handleSellerPlan(post(`${SELLER_PLAN_PATH}?host=${HOST}`, { "PAYMENT-SIGNATURE": header }), deps);
      await verifyStarted.promise;
      const key = authorizationKey(SELLER_PLAN_NETWORK, { from: payer.address, nonce });
      assert.equal(await store.get(key), null, "received row must not exist before verify succeeds");
      const second = handleSellerPlan(post(`${SELLER_PLAN_PATH}?host=${HOST}`, { "PAYMENT-SIGNATURE": header }), deps);
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(await store.get(key), null);
      assert.equal(claimCalls, 0, "claimAndSettle must not run while verify is in flight");
      assert.equal(settles.length, 0, "facilitator settle must not run while verify is in flight");
      verifyHold.resolve();
      const [firstRes, secondRes] = await Promise.all([first, second]);
      store.markSettling = originalMarkSettling;
      const statuses = [firstRes.status, secondRes.status];
      assert.ok(statuses.includes(200), JSON.stringify(statuses));
      assert.equal(settles.length, 1);
      assert.equal((await store.get(key))?.state, "settled");
    } finally {
      await restoreVerifyingStateSql();
    }
  });

  test("pg: without verifying-state SQL, two concurrent signatures settle once", async () => {
    applySellerPlanPgMigrations(TEST_DB);
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { createPgSellerPlanStore } = await import("@/lib/billing/seller-plan-pg");
    const { handleSellerPlan, handleSellerPlanProof, handleSellerPlanProofConfirm } = await import("@/lib/billing/seller-plan-core");
    const { SELLER_PLAN_PATH, SELLER_PLAN_ROUTE, SELLER_PLAN_TIER_29, sellerPlanWellKnownUrl } = await import(
      "@/lib/billing/seller-plan-terms"
    );
    const { signAuthorization, headerFor, facilitatorFor, FakeBaseChain, payer } = await import("./helpers/pro-usdc-fakes");
    const { paymentRequirements } = await import("@/lib/x402/base-usdc");
    const { PRO_USDC_PAY_TO } = await import("@/lib/billing/pro-usdc-plan");

    const db = getDb();
    assert.ok(db);
    try {
      await revertToPreVerifyingConstraint(db, sql);
      await db.execute(sql`DELETE FROM seller_plan_authorizations`);
      await db.execute(sql`DELETE FROM seller_plan_grants`);
      await db.execute(sql`DELETE FROM seller_plan_proofs`);
      await db.execute(sql`DELETE FROM seller_plan_challenges`);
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
      let proofBody = "missing";
      const deps = {
        store,
        verifyPayment: async (...args: Parameters<NonNullable<typeof pay.verifyPayment>>) => {
          await new Promise((r) => setTimeout(r, 200));
          return pay.verifyPayment!(...args);
        },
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

      const [ra, rb] = await Promise.all([
        handleSellerPlan(post(`${SELLER_PLAN_PATH}?host=${HOST}`, { "PAYMENT-SIGNATURE": await headerForNonce(`0x${"e1".repeat(32)}` as Hex) }), deps),
        handleSellerPlan(post(`${SELLER_PLAN_PATH}?host=${HOST}`, { "PAYMENT-SIGNATURE": await headerForNonce(`0x${"e2".repeat(32)}` as Hex) }), deps),
      ]);
      assert.deepEqual([ra.status, rb.status].sort(), [200, 409]);
      assert.equal(settles.length, 1);
    } finally {
      await restoreVerifyingStateSql();
    }
  });

  test("pg: after verifying-state SQL, two concurrent signatures settle once", async () => {
    applySellerPlanPgMigrations(TEST_DB);
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { createPgSellerPlanStore } = await import("@/lib/billing/seller-plan-pg");
    const { handleSellerPlan, handleSellerPlanProof, handleSellerPlanProofConfirm } = await import("@/lib/billing/seller-plan-core");
    const { SELLER_PLAN_PATH, SELLER_PLAN_ROUTE, SELLER_PLAN_TIER_29, sellerPlanWellKnownUrl } = await import(
      "@/lib/billing/seller-plan-terms"
    );
    const { signAuthorization, headerFor, facilitatorFor, FakeBaseChain, payer } = await import("./helpers/pro-usdc-fakes");
    const { paymentRequirements } = await import("@/lib/x402/base-usdc");
    const { PRO_USDC_PAY_TO } = await import("@/lib/billing/pro-usdc-plan");

    const db = getDb();
    assert.ok(db);
    await db.execute(sql`DELETE FROM seller_plan_authorizations`);
    await db.execute(sql`DELETE FROM seller_plan_grants`);
    await db.execute(sql`DELETE FROM seller_plan_proofs`);
    await db.execute(sql`DELETE FROM seller_plan_challenges`);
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
    let proofBody = "missing";
    const deps = {
      store,
      verifyPayment: async (...args: Parameters<NonNullable<typeof pay.verifyPayment>>) => {
        await new Promise((r) => setTimeout(r, 200));
        return pay.verifyPayment!(...args);
      },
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

    const [ra, rb] = await Promise.all([
      handleSellerPlan(post(`${SELLER_PLAN_PATH}?host=${HOST}`, { "PAYMENT-SIGNATURE": await headerForNonce(`0x${"e3".repeat(32)}` as Hex) }), deps),
      handleSellerPlan(post(`${SELLER_PLAN_PATH}?host=${HOST}`, { "PAYMENT-SIGNATURE": await headerForNonce(`0x${"e4".repeat(32)}` as Hex) }), deps),
    ]);
    assert.deepEqual([ra.status, rb.status].sort(), [200, 409]);
    assert.equal(settles.length, 1);
  });

  test("pg: code before verifying-state SQL still settles a headerless extend POST", async () => {
    const { execFileSync } = await import("node:child_process");
    const { join } = await import("node:path");
    applySellerPlanPgMigrations(TEST_DB);
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { createPgSellerPlanStore } = await import("@/lib/billing/seller-plan-pg");
    const { handleSellerPlan, handleSellerPlanProof, handleSellerPlanProofConfirm } = await import("@/lib/billing/seller-plan-core");
    const { SELLER_PLAN_PATH, SELLER_PLAN_ROUTE, SELLER_PLAN_TIER_29, sellerPlanWellKnownUrl } = await import(
      "@/lib/billing/seller-plan-terms"
    );
    const { signAuthorization, headerFor, facilitatorFor, FakeBaseChain, payer } = await import("./helpers/pro-usdc-fakes");
    const { paymentRequirements } = await import("@/lib/x402/base-usdc");
    const { PRO_USDC_PAY_TO } = await import("@/lib/billing/pro-usdc-plan");

    const db = getDb();
    assert.ok(db);
    const constraint = (await db.execute(sql`
      SELECT pg_get_constraintdef(oid) AS def
      FROM pg_constraint
      WHERE conname = 'seller_plan_authorizations_state_check'
    `)) as { rows?: { def: string }[] };
    void constraint;
    try {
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

      await db.execute(sql`DELETE FROM seller_plan_authorizations`);
      await db.execute(sql`DELETE FROM seller_plan_grants`);
      await db.execute(sql`DELETE FROM seller_plan_proofs`);
      await db.execute(sql`DELETE FROM seller_plan_challenges`);
      await db.execute(sql`DELETE FROM x402_overage_payments WHERE route = ${SELLER_PLAN_ROUTE}`);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE source = 'seller_plan_pg_test'`);
      await db.execute(sql`
        INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset)
        VALUES (${`${HOST}/pay`}, ${`https://${HOST}/pay`}, 'seller_plan_pg_test', 'GET', 'eip155:8453', ${SELLER_PAY_TO}, '10000', ${USDC})
      `);

      const chain = new FakeBaseChain(() => Math.floor(Date.now() / 1000));
      const settles: { key: string; request: number }[] = [];
      const pay = facilitatorFor(chain, { mode: "settled", calls: settles, request: 0 });
      const store = createPgSellerPlanStore(db);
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
      const signed = await signAuthorization({
        nonce: `0x${"c3".repeat(32)}` as Hex,
        validAfter: Math.floor(Date.now() / 1000) - 60,
        validBefore: Math.floor(Date.now() / 1000) + 600,
        value: SELLER_PLAN_TIER_29.amountAtomic,
        to: PRO_USDC_PAY_TO,
        account: payer,
      });
      signed.payload.accepted = paymentRequirements({ amount: SELLER_PLAN_TIER_29.amountAtomic, payTo: PRO_USDC_PAY_TO });
      const paid = await handleSellerPlan(
        post(`${SELLER_PLAN_PATH}?host=${HOST}`, { "PAYMENT-SIGNATURE": headerFor(signed) }),
        deps,
      );
      assert.equal(paid.status, 200, JSON.stringify(await paid.clone().json()));
      assert.equal(settles.length, 1);
    } finally {
      execFileSync(
        "psql",
        [TEST_DB, "-q", "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql/2026-12-12-seller-plan.sql")],
        { stdio: "pipe" },
      );
      applySellerPlanPgMigrations(TEST_DB);
    }
  });
}
