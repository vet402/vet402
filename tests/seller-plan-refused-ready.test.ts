// 拒否台帳が一度 ready になったあとの欠測は、拒否なしと読まず 503 で清算しない。
// Run: env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/seller-plan-refused-ready.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import type { Hex } from "viem";

import {
  handleSellerPlan,
  handleSellerPlanProof,
  handleSellerPlanProofConfirm,
  SELLER_PLAN_BROWSER_PAY_HEADER,
  type SellerPlanDeps,
} from "@/lib/billing/seller-plan-core";
import { markSellerPlanBrowserRefusedReadyForTest, resetSellerPlanSchemaReadyForTest } from "@/lib/billing/seller-plan-handler";
import { createMemorySellerPlanStore } from "@/lib/billing/seller-plan-memory";
import { SELLER_PLAN_PATH, SELLER_PLAN_TIER_99 } from "@/lib/billing/seller-plan-terms";
import { paymentRequirements } from "@/lib/x402/base-usdc";
import { PRO_USDC_PAY_TO } from "@/lib/billing/pro-usdc-plan";
import { facilitatorFor, FakeBaseChain, headerFor, signAuthorization } from "./helpers/pro-usdc-fakes";

const HOST = "shop.example";
const T0 = Date.parse("2026-12-12T00:00:00.000Z");
const allowAll = async (_key: string, limit: number) => ({ allowed: true, limit, remaining: limit, resetAt: 0 });

afterEach(() => {
  resetSellerPlanSchemaReadyForTest();
});

async function proveHost(deps: SellerPlanDeps) {
  const issued = await handleSellerPlanProof(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}`, { method: "POST", headers: { "content-type": "application/json" } }),
    deps,
    { host: HOST },
  );
  const { token } = (await issued.json()) as { token: string };
  const confirmed = await handleSellerPlanProofConfirm(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}`, { method: "POST", headers: { "content-type": "application/json" } }),
    { ...deps, fetchImpl: async () => new Response(token) },
    { host: HOST },
  );
  assert.equal(confirmed.status, 200);
}

async function signedHeader(nonceByte: string) {
  const nonce = `0x${nonceByte.repeat(32)}` as Hex;
  const signed = await signAuthorization({
    nonce,
    value: SELLER_PLAN_TIER_99.amountAtomic,
    validAfter: 0,
    validBefore: Math.floor(T0 / 1000) + 600,
    to: PRO_USDC_PAY_TO,
  });
  signed.payload.accepted = paymentRequirements({ amount: SELLER_PLAN_TIER_99.amountAtomic, payTo: PRO_USDC_PAY_TO });
  return headerFor(signed);
}

function missingRefusedTable(): Error {
  return Object.assign(new Error('relation "seller_plan_browser_refused_nonces" does not exist'), { code: "42P01" });
}

test("after refused ledger ready, missing SELECT is 503 and does not settle, with or without browser header", async () => {
  resetSellerPlanSchemaReadyForTest();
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
  markSellerPlanBrowserRefusedReadyForTest();
  store.isBrowserRefusedAuthorization = async () => {
    throw missingRefusedTable();
  };
  const header = await signedHeader("d1");
  const headerSets: Record<string, string>[] = [
    { "PAYMENT-SIGNATURE": header },
    { "PAYMENT-SIGNATURE": header, [SELLER_PLAN_BROWSER_PAY_HEADER]: "1" },
  ];
  for (const headers of headerSets) {
    const res = await handleSellerPlan(
      new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
        method: "POST",
        headers,
      }),
      deps,
    );
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(res.status, 503, JSON.stringify(body));
    assert.equal(body.error, "seller_plan_not_ready");
    assert.equal(settles.length, 0);
    assert.equal(store.ledger.length, 0);
  }
});

test("before refused ledger is ready, missing SELECT still lets a headerless POST settle", async () => {
  resetSellerPlanSchemaReadyForTest();
  const store = createMemorySellerPlanStore({ now: () => T0 });
  store.setReceipt("500000000", "2026-12-12T00:00:00.000Z");
  const chain = new FakeBaseChain(() => Math.floor(T0 / 1000));
  const settles: { key: string; request: number }[] = [];
  const base = facilitatorFor(chain, { mode: "settled", calls: settles, request: 0 });
  store.isBrowserRefusedAuthorization = async () => false;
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
  const res = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: { "PAYMENT-SIGNATURE": await signedHeader("d2") },
    }),
    deps,
  );
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  assert.equal(settles.length, 1);
});
