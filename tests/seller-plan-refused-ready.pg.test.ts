// 拒否台帳 ready 後の欠測を使い捨て Postgres で見る。facilitator は偽物。実際の支払いはしない。
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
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
  test("seller plan refused-ready pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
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

  test("pg: after refused ledger ready, missing table is 503 and does not settle, with or without browser header", async () => {
    applySellerPlanPgMigrations(TEST_DB);
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { rowsOf } = await import("@/lib/settlements/upsert");
    const { createPgSellerPlanStore } = await import("@/lib/billing/seller-plan-pg");
    const { handleSellerPlan, handleSellerPlanProof, handleSellerPlanProofConfirm, SELLER_PLAN_BROWSER_PAY_HEADER } =
      await import("@/lib/billing/seller-plan-core");
    const { handleSellerPlanHttp, resetSellerPlanSchemaReadyForTest } = await import("@/lib/billing/seller-plan-handler");
    const { SELLER_PLAN_PATH, SELLER_PLAN_ROUTE, SELLER_PLAN_TIER_29, sellerPlanWellKnownUrl } = await import(
      "@/lib/billing/seller-plan-terms"
    );
    const { signAuthorization, headerFor, facilitatorFor, FakeBaseChain } = await import("./helpers/pro-usdc-fakes");
    const { paymentRequirements } = await import("@/lib/x402/base-usdc");
    const { PRO_USDC_PAY_TO } = await import("@/lib/billing/pro-usdc-plan");

    const db = getDb();
    assert.ok(db);
    resetSellerPlanSchemaReadyForTest();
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

    const readyProbe = await handleSellerPlanHttp(
      new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${HOST}`, {
        method: "POST",
        headers: { "PAYMENT-SIGNATURE": "opaque", [SELLER_PLAN_BROWSER_PAY_HEADER]: "1" },
      }),
    );
    assert.notEqual(readyProbe.status, 503, JSON.stringify(await readyProbe.clone().json()));

    const nonce = `0x${"e1".repeat(32)}` as Hex;
    const signed = await signAuthorization({
      nonce,
      validAfter: Math.floor(Date.now() / 1000) - 60,
      validBefore: Math.floor(Date.now() / 1000) + 600,
      value: SELLER_PLAN_TIER_29.amountAtomic,
      to: PRO_USDC_PAY_TO,
    });
    signed.payload.accepted = paymentRequirements({ amount: SELLER_PLAN_TIER_29.amountAtomic, payTo: PRO_USDC_PAY_TO });
    const header = headerFor(signed);
    const { payer } = await import("./helpers/pro-usdc-fakes");
    await store.rememberBrowserRefusedAuthorization({
      network: "eip155:8453",
      payer: payer.address.toLowerCase(),
      nonce,
    });

    try {
      await db.execute(sql`DROP TABLE IF EXISTS seller_plan_browser_refused_nonces`);
      const headerSets: Record<string, string>[] = [
        { "PAYMENT-SIGNATURE": header },
        { "PAYMENT-SIGNATURE": header, [SELLER_PLAN_BROWSER_PAY_HEADER]: "1" },
      ];
      for (const headers of headerSets) {
        const res = await handleSellerPlan(post(`${SELLER_PLAN_PATH}?host=${HOST}`, headers), deps);
        const body = (await res.json()) as Record<string, unknown>;
        assert.equal(res.status, 503, JSON.stringify(body));
        assert.equal(body.error, "seller_plan_not_ready");
        assert.equal(settles.length, 0);
      }
      const ledger = rowsOf<{ n: string }>(
        await db.execute(sql`SELECT count(*)::text AS n FROM x402_overage_payments WHERE route = ${SELLER_PLAN_ROUTE}`),
      )[0];
      assert.equal(ledger?.n, "0");
    } finally {
      resetSellerPlanSchemaReadyForTest();
      execFileSync(
        "psql",
        [TEST_DB, "-q", "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql/2026-12-20-seller-plan-refused-nonces.sql")],
        { stdio: "pipe" },
      );
    }
  });
}
