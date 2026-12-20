// 検証中の同じ署名の再送は清算しない。insertReceived は verifying、検証後に received。
// Run: env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/seller-plan-verify-resend.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import type { Hex } from "viem";

import { handleSellerPlan, handleSellerPlanProof, handleSellerPlanProofConfirm, type SellerPlanDeps } from "@/lib/billing/seller-plan-core";
import { createMemorySellerPlanStore } from "@/lib/billing/seller-plan-memory";
import { SELLER_PLAN_NETWORK, SELLER_PLAN_PATH, SELLER_PLAN_TIER_99 } from "@/lib/billing/seller-plan-terms";
import { authorizationKey, type Eip3009Authorization } from "@/lib/payments/core/identity";
import { paymentRequirements } from "@/lib/x402/base-usdc";
import { PRO_USDC_PAY_TO } from "@/lib/billing/pro-usdc-plan";
import { facilitatorFor, FakeBaseChain, headerFor, payer, signAuthorization } from "./helpers/pro-usdc-fakes";

const HOST = "shop.example";
const T0 = Date.parse("2026-12-12T00:00:00.000Z");
const allowAll = async (_key: string, limit: number) => ({ allowed: true, limit, remaining: limit, resetAt: 0 });

function payReq(header: string) {
  return new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
    method: "POST",
    headers: { "PAYMENT-SIGNATURE": header },
  });
}

async function proveHost(deps: SellerPlanDeps) {
  const issued = await handleSellerPlanProof(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}`, { method: "POST", headers: { "content-type": "application/json" } }),
    deps,
    { host: HOST },
  );
  const { token } = (await issued.json()) as { token: string };
  const confirmed = await handleSellerPlanProofConfirm(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}`, { method: "POST", headers: { "content-type": "application/json" } }),
    {
      ...deps,
      fetchImpl: async () => new Response(token),
    },
    { host: HOST },
  );
  assert.equal(confirmed.status, 200);
}

async function signedHeader() {
  const nonce = `0x${"a1".repeat(32)}` as Hex;
  const signed = await signAuthorization({
    nonce,
    value: SELLER_PLAN_TIER_99.amountAtomic,
    validAfter: 0,
    validBefore: Math.floor(T0 / 1000) + 600,
    to: PRO_USDC_PAY_TO,
  });
  signed.payload.accepted = paymentRequirements({ amount: SELLER_PLAN_TIER_99.amountAtomic, payTo: PRO_USDC_PAY_TO });
  return { header: headerFor(signed), nonce };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

test("same signature resent while verify is in flight does not claim or settle", async () => {
  const store = createMemorySellerPlanStore({ now: () => T0 });
  store.setReceipt("500000000", "2026-12-12T00:00:00.000Z");
  const chain = new FakeBaseChain(() => Math.floor(T0 / 1000));
  const settles: { key: string; request: number }[] = [];
  const base = facilitatorFor(chain, { mode: "settled", calls: settles, request: 0 });
  const verifyHold = deferred<void>();
  const verifyStarted = deferred<void>();
  let claimCalls = 0;
  const originalMarkSettling = store.markSettling.bind(store);
  store.markSettling = async (k) => {
    claimCalls += 1;
    return originalMarkSettling(k);
  };
  const deps: SellerPlanDeps = {
    store,
    nowMs: () => T0,
    verifyPayment: async (...args) => {
      verifyStarted.resolve();
      await verifyHold.promise;
      return base.verifyPayment!(...args);
    },
    settlePayment: base.settlePayment,
    cdpConfigured: () => true,
    isOwnWallet: async () => false,
    resolver: null,
    fetchImpl: async () => new Response("nope", { status: 404 }),
    rateLimit: allowAll,
  };
  await proveHost(deps);
  const { header, nonce } = await signedHeader();
  const first = handleSellerPlan(payReq(header), deps);
  await verifyStarted.promise;
  const key = authorizationKey(SELLER_PLAN_NETWORK, { from: payer.address, nonce });
  assert.equal((await store.get(key))?.state, "verifying");
  const second = await handleSellerPlan(payReq(header), deps);
  const secondBody = (await second.json()) as Record<string, unknown>;
  assert.equal(second.status, 202, JSON.stringify(secondBody));
  assert.equal(secondBody.charged, "unknown");
  assert.equal(claimCalls, 0);
  assert.equal(settles.length, 0);
  verifyHold.resolve();
  const firstRes = await first;
  assert.equal(firstRes.status, 200, JSON.stringify(await firstRes.clone().json()));
  assert.equal(claimCalls, 1);
  assert.equal(settles.length, 1);
  assert.equal((await store.get(key))?.state, "settled");
});

test("same signature resent while verify is in flight stays failed with zero settles when verify is invalid", async () => {
  const store = createMemorySellerPlanStore({ now: () => T0 });
  store.setReceipt("500000000", "2026-12-12T00:00:00.000Z");
  const chain = new FakeBaseChain(() => Math.floor(T0 / 1000));
  const settles: { key: string; request: number }[] = [];
  const base = facilitatorFor(chain, { mode: "settled", calls: settles, request: 0 });
  const verifyHold = deferred<void>();
  const verifyStarted = deferred<void>();
  let claimCalls = 0;
  const originalMarkSettling = store.markSettling.bind(store);
  store.markSettling = async (k) => {
    claimCalls += 1;
    return originalMarkSettling(k);
  };
  const deps: SellerPlanDeps = {
    store,
    nowMs: () => T0,
    verifyPayment: async () => {
      verifyStarted.resolve();
      await verifyHold.promise;
      return { isValid: false, invalidReason: "payment_invalid" };
    },
    settlePayment: base.settlePayment,
    cdpConfigured: () => true,
    isOwnWallet: async () => false,
    resolver: null,
    fetchImpl: async () => new Response("nope", { status: 404 }),
    rateLimit: allowAll,
  };
  await proveHost(deps);
  const { header, nonce } = await signedHeader();
  const first = handleSellerPlan(payReq(header), deps);
  await verifyStarted.promise;
  const second = await handleSellerPlan(payReq(header), deps);
  const secondBody = (await second.json()) as Record<string, unknown>;
  assert.equal(second.status, 202, JSON.stringify(secondBody));
  assert.equal(secondBody.charged, "unknown");
  assert.equal(claimCalls, 0);
  assert.equal(settles.length, 0);
  verifyHold.resolve();
  const firstRes = await first;
  assert.equal(firstRes.status, 402, JSON.stringify(await firstRes.clone().json()));
  const key = authorizationKey(SELLER_PLAN_NETWORK, { from: payer.address, nonce });
  assert.equal((await store.get(key))?.state, "failed");
  assert.equal(claimCalls, 0);
  assert.equal(settles.length, 0);
});

test("without verifying state, verify runs before any received row and a same-signature resend does not settle", async () => {
  const store = createMemorySellerPlanStore({ now: () => T0, verifyingWritable: false });
  store.setReceipt("500000000", "2026-12-12T00:00:00.000Z");
  const chain = new FakeBaseChain(() => Math.floor(T0 / 1000));
  const settles: { key: string; request: number }[] = [];
  const base = facilitatorFor(chain, { mode: "settled", calls: settles, request: 0 });
  const verifyHold = deferred<void>();
  const verifyStarted = deferred<void>();
  let claimCalls = 0;
  const originalMarkSettling = store.markSettling.bind(store);
  store.markSettling = async (k) => {
    claimCalls += 1;
    return originalMarkSettling(k);
  };
  const deps: SellerPlanDeps = {
    store,
    nowMs: () => T0,
    verifyPayment: async (...args) => {
      verifyStarted.resolve();
      await verifyHold.promise;
      return base.verifyPayment!(...args);
    },
    settlePayment: base.settlePayment,
    cdpConfigured: () => true,
    isOwnWallet: async () => false,
    resolver: null,
    fetchImpl: async () => new Response("nope", { status: 404 }),
    rateLimit: allowAll,
  };
  await proveHost(deps);
  const { header, nonce } = await signedHeader();
  const first = handleSellerPlan(payReq(header), deps);
  await verifyStarted.promise;
  const key = authorizationKey(SELLER_PLAN_NETWORK, { from: payer.address, nonce });
  assert.equal(await store.get(key), null, "received row must not exist before verify succeeds");
  const second = handleSellerPlan(payReq(header), deps);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(await store.get(key), null);
  assert.equal(claimCalls, 0);
  assert.equal(settles.length, 0);
  verifyHold.resolve();
  const [firstRes, secondRes] = await Promise.all([first, second]);
  const statuses = [firstRes.status, secondRes.status].sort();
  assert.ok(statuses.includes(200), JSON.stringify({ first: firstRes.status, second: secondRes.status }));
  assert.equal(settles.length, 1);
  assert.equal((await store.get(key))?.state, "settled");
});

test("a pre-existing received row still settles on resend", async () => {
  const store = createMemorySellerPlanStore({ now: () => T0 });
  store.setReceipt("500000000", "2026-12-12T00:00:00.000Z");
  const chain = new FakeBaseChain(() => Math.floor(T0 / 1000));
  const settles: { key: string; request: number }[] = [];
  const base = facilitatorFor(chain, { mode: "settled", calls: settles, request: 0 });
  const deps: SellerPlanDeps = {
    store,
    nowMs: () => T0,
    verifyPayment: base.verifyPayment,
    settlePayment: base.settlePayment,
    cdpConfigured: () => true,
    isOwnWallet: async () => false,
    resolver: null,
    fetchImpl: async () => new Response("nope", { status: 404 }),
    rateLimit: allowAll,
  };
  await proveHost(deps);
  const { header, nonce } = await signedHeader();
  const auth = (JSON.parse(Buffer.from(header, "base64").toString("utf8")) as { payload: { authorization: Eip3009Authorization } })
    .payload.authorization;
  const { authHash } = await import("@/lib/payments/core/identity");
  assert.equal(
    await store.insertReceived({
      ...authorizationKey(SELLER_PLAN_NETWORK, auth),
      authHash: authHash(auth),
      host: HOST,
      payTo: auth.to.toLowerCase(),
      valueAtomic: auth.value,
      tier: "99",
      validAfter: Number(auth.validAfter),
      validBefore: Number(auth.validBefore),
    }),
    true,
  );
  const key = authorizationKey(SELLER_PLAN_NETWORK, { from: payer.address, nonce });
  const planted = await store.get(key);
  assert.ok(planted);
  if (planted.state === "verifying") {
    assert.equal(await store.markVerified(key), true);
  }
  assert.equal((await store.get(key))?.state, "received");
  const res = await handleSellerPlan(payReq(header), deps);
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  assert.equal(settles.length, 1);
});
