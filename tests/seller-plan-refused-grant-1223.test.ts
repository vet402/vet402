// 断った API 署名は、別支払いが枠を延ばしたあとだけ 200。前からある枠だけでは 200 にしない。
// Run: env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/seller-plan-refused-grant-1223.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import type { Hex } from "viem";
import { handleSellerPlan, type SellerPlanDeps } from "@/lib/billing/seller-plan-core";
import { createMemorySellerPlanStore } from "@/lib/billing/seller-plan-memory";
import { SELLER_PLAN_PATH, SELLER_PLAN_TIER_99 } from "@/lib/billing/seller-plan-terms";
import { paymentRequirements } from "@/lib/x402/base-usdc";
import { PRO_USDC_PAY_TO } from "@/lib/billing/pro-usdc-plan";
import { facilitatorFor, FakeBaseChain, headerFor, signAuthorization } from "./helpers/pro-usdc-fakes";

const HOST = "grant-refused.example";
const T0 = Date.parse("2026-12-20T00:00:00.000Z");
const NETWORK = "eip155:8453";
const allowAll = async (_key: string, limit: number) => ({ allowed: true, limit, remaining: limit, resetAt: 0 });

async function signedHeader(byte: string) {
  const nonce = `0x${byte.repeat(32)}` as Hex;
  const signed = await signAuthorization({
    nonce,
    value: SELLER_PLAN_TIER_99.amountAtomic,
    validAfter: 0,
    validBefore: Math.floor(T0 / 1000) + 600,
    to: PRO_USDC_PAY_TO,
  });
  signed.payload.accepted = paymentRequirements({ amount: SELLER_PLAN_TIER_99.amountAtomic, payTo: PRO_USDC_PAY_TO });
  const payer = (signed.payload.payload as { authorization: { from: string } }).authorization.from.toLowerCase();
  return { header: headerFor(signed), nonce, payer };
}

async function grantHostFromSettledPayment(store: ReturnType<typeof createMemorySellerPlanStore>, nonceByte: string, grantAtIso: string) {
  const nonce = `0x${nonceByte.repeat(32)}` as Hex;
  const signed = await signAuthorization({
    nonce,
    value: SELLER_PLAN_TIER_99.amountAtomic,
    validAfter: 0,
    validBefore: Math.floor(T0 / 1000) + 600,
    to: PRO_USDC_PAY_TO,
  });
  const payer = (signed.payload.payload as { authorization: { from: string } }).authorization.from.toLowerCase();
  const key = { network: NETWORK, payer, nonce };
  await store.insertReceived({
    network: NETWORK,
    payer,
    nonce,
    authHash: "grant-hash",
    host: HOST,
    payTo: PRO_USDC_PAY_TO.toLowerCase(),
    valueAtomic: SELLER_PLAN_TIER_99.amountAtomic,
    tier: "99",
    validAfter: 0,
    validBefore: Math.floor(T0 / 1000) + 600,
  });
  await store.markVerified(key);
  await store.markSettling(key);
  await store.finishSettled(key, "0xgrant", null, false);
  await store.grantIfNeeded(key, grantAtIso, 30);
}

function deps(store: ReturnType<typeof createMemorySellerPlanStore>, nowMs: number): SellerPlanDeps {
  return {
    store,
    nowMs: () => nowMs,
    cdpConfigured: () => true,
    isOwnWallet: async () => false,
    resolver: null,
    fetchImpl: async () => new Response("ok"),
    rateLimit: allowAll,
  };
}

test("API refused signature can settle when the host grant was not extended after the refusal", async () => {
  const store = createMemorySellerPlanStore({ now: () => T0, listedHosts: [HOST] });
  store.proveWithoutTokenHash(HOST);
  store.setReceipt("500000000", "2026-12-20T00:00:00.000Z");
  await grantHostFromSettledPayment(store, "a1", new Date(T0 - 86_400_000).toISOString());
  const chain = new FakeBaseChain(() => Math.floor(T0 / 1000));
  const settles: { key: string; request: number }[] = [];
  const base = facilitatorFor(chain, { mode: "settled", calls: settles, request: 0 });
  const { header, nonce, payer } = await signedHeader("b2");
  await store.rememberBrowserRefusedAuthorization({ network: NETWORK, payer, nonce }, { apiMaySettleLater: true });
  const res = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: { "PAYMENT-SIGNATURE": header },
    }),
    { ...deps(store, T0), verifyPayment: base.verifyPayment, settlePayment: base.settlePayment },
  );
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.charged, true);
  assert.equal(settles.length, 1);
});

test("API refused signature returns 200 without settling after another payment extended the grant", async () => {
  let nowMs = T0;
  const store = createMemorySellerPlanStore({ now: () => nowMs, listedHosts: [HOST] });
  store.proveWithoutTokenHash(HOST);
  store.setReceipt("500000000", "2026-12-20T00:00:00.000Z");
  const { header, nonce, payer } = await signedHeader("c3");
  await store.rememberBrowserRefusedAuthorization({ network: NETWORK, payer, nonce }, { apiMaySettleLater: true });
  nowMs = T0 + 60_000;
  await grantHostFromSettledPayment(store, "d4", new Date(nowMs).toISOString());
  nowMs = T0 + 120_000;
  const res = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: { "PAYMENT-SIGNATURE": header },
    }),
    deps(store, nowMs),
  );
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.charged, false);
  assert.equal(body.extended, false);
});