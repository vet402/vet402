// 同時 insert で負けた API 署名は Postgres で拒否の表に書かれ、勝者の後も再送で settle しない。
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import type { Hex } from "viem";

import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { SELLER_PLAN_PG_LOCK, holdPgFileLock } from "./helpers/pg-file-lock";
import { applySellerPlanPgMigrations } from "./helpers/seller-plan-pg-migrate";

const TEST_DB = process.env.TEST_DATABASE_URL;
const HOST = "concurrent-refuse-1223.pg.invalid";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const SELLER_PAY_TO = "0x1234567890abcdef1234567890abcdef12345678";
const N1 = `0x${"e1".repeat(32)}`;
const N2 = `0x${"e2".repeat(32)}`;

if (!TEST_DB) {
  test("seller plan concurrent api refuse pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  let releaseLock: (() => Promise<void>) | null = null;
  before(async () => {
    releaseLock = await holdPgFileLock(TEST_DB, SELLER_PLAN_PG_LOCK);
    applySellerPlanPgMigrations(TEST_DB);
  });
  after(async () => {
    await releaseLock?.();
  });

  test("postgres: concurrent API signatures — loser is refused and does not settle on resend", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { createPgSellerPlanStore } = await import("@/lib/billing/seller-plan-pg");
    const { handleSellerPlan, handleSellerPlanProof, handleSellerPlanProofConfirm } = await import("@/lib/billing/seller-plan-core");
    const { SELLER_PLAN_PATH, SELLER_PLAN_TIER_29, sellerPlanWellKnownUrl } = await import("@/lib/billing/seller-plan-terms");
    const { createProUsdcChainResolver } = await import("@/lib/billing/pro-usdc-chain-resolver");
    const { paymentRequirements } = await import("@/lib/x402/base-usdc");
    const { PRO_USDC_PAY_TO } = await import("@/lib/billing/pro-usdc-plan");
    const { FakeBaseChain, facilitatorFor, headerFor, payer, signAuthorization } = await import("./helpers/pro-usdc-fakes");

    const db = getDb();
    assert.ok(db);
    await db.execute(sql`DELETE FROM seller_plan_browser_refused_nonces`);
    await db.execute(sql`DELETE FROM seller_plan_authorizations`);
    await db.execute(sql`DELETE FROM seller_plan_grants`);
    await db.execute(sql`DELETE FROM seller_plan_proofs`);
    await db.execute(sql`DELETE FROM seller_plan_challenges`);
    await db.execute(sql`DELETE FROM x402_endpoints WHERE source = 'concurrent_refuse_pg'`);

    await db.execute(sql`
      INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset)
      VALUES (${`${HOST}/pay`}, ${`https://${HOST}/pay`}, 'concurrent_refuse_pg', 'GET', 'eip155:8453', ${SELLER_PAY_TO},
        '10000', ${USDC})
    `);

    const T0 = Date.parse("2026-12-20T00:00:00.000Z");
    const chain = new FakeBaseChain(() => Math.floor(T0 / 1000));
    const settles: { key: string; request: number }[] = [];
    const base = facilitatorFor(chain, { mode: "slow_settled", slowMs: 200, calls: settles, request: 0 });
    const verify = base.verifyPayment!;
    const store = createPgSellerPlanStore(db);
    let proofBody = "missing";
    const allowAll = async (_key: string, limit: number) => ({ allowed: true, limit, remaining: limit, resetAt: 0 });
    const deps = {
      store,
      nowMs: () => T0,
      cdpConfigured: () => true,
      isOwnWallet: async () => false,
      resolver: createProUsdcChainResolver(chain),
      fetchImpl: async (url: string) => {
        assert.equal(url, sellerPlanWellKnownUrl(HOST));
        return new Response(proofBody);
      },
      rateLimit: allowAll,
      verifyPayment: (async (...args: Parameters<NonNullable<typeof verify>>) => {
        await new Promise((r) => setTimeout(r, 120));
        return verify(...args);
      }) as typeof verify,
      settlePayment: base.settlePayment,
    };

    const post = (path: string, headers: Record<string, string> = {}) =>
      new NextRequest(`https://vet402.com${path}`, { method: "POST", headers });

    const issued = await (await handleSellerPlanProof(post("/api/v1/billing/seller-plan/proof"), deps, { host: HOST })).json();
    proofBody = issued.token as string;
    assert.equal((await handleSellerPlanProofConfirm(post("/api/v1/billing/seller-plan/proof/confirm"), deps, { host: HOST })).status, 200);

    async function sig(nonce: string) {
      const s = await signAuthorization({
        nonce: nonce as Hex,
        validAfter: Math.floor(T0 / 1000) - 600,
        validBefore: Math.floor(T0 / 1000) + 600,
        value: SELLER_PLAN_TIER_29.amountAtomic,
        to: PRO_USDC_PAY_TO,
        account: payer,
      });
      s.payload.accepted = paymentRequirements({ amount: SELLER_PLAN_TIER_29.amountAtomic, payTo: PRO_USDC_PAY_TO });
      return headerFor(s);
    }

    const hA = await sig(N1);
    const hB = await sig(N2);
    const pay = (header: string) =>
      handleSellerPlan(
        new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
          method: "POST",
          headers: { "PAYMENT-SIGNATURE": header },
        }),
        deps,
      );

    assert.equal(await store.listed(HOST), true, "fixture must be buyable before pay");
    const [a, b] = await Promise.all([pay(hA), pay(hB)]);
    const bodyA = await a.json();
    const bodyB = await b.json();
    assert.deepEqual([a.status, b.status].sort(), [200, 409], JSON.stringify([bodyA, bodyB]));
    const refused = a.status === 409 ? a : b;
    const refusedBody = a.status === 409 ? bodyA : bodyB;
    assert.equal(refusedBody.error, "seller_plan_payment_open");
    const loserNonce = a.status === 409 ? N1 : N2;
    const loserHeader = a.status === 409 ? hA : hB;
    assert.ok(
      await store.isBrowserRefusedAuthorization({
        network: "eip155:8453",
        payer: payer.address.toLowerCase(),
        nonce: loserNonce.toLowerCase(),
      }),
    );
    assert.equal(settles.length, 1);
    const resend = await pay(loserHeader);
    const body = await resend.json();
    assert.equal(resend.status, 409, JSON.stringify(body));
    assert.equal(body.error, "seller_plan_signature_refused");
    assert.equal(settles.length, 1);
  });
}