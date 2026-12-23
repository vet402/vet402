// API は 409 seller_plan_payment_open で断った署名を覚え、前の支払いの後も再送で settle しない。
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

async function signedHeader(byte: string, payer?: string) {
  const nonce = `0x${byte.repeat(32)}` as Hex;
  const signed = await signAuthorization({
    nonce,
    value: SELLER_PLAN_TIER_99.amountAtomic,
    validAfter: 0,
    validBefore: Math.floor(T0 / 1000) + 600,
    to: PRO_USDC_PAY_TO,
  });
  signed.payload.accepted = paymentRequirements({ amount: SELLER_PLAN_TIER_99.amountAtomic, payTo: PRO_USDC_PAY_TO });
  const from = (signed.payload.payload as { authorization: { from: string } }).authorization.from.toLowerCase();
  return { header: headerFor(signed), nonce, payer: payer ?? from };
}

function deps(
  store: ReturnType<typeof createMemorySellerPlanStore>,
  nowMs: number,
  base: ReturnType<typeof facilitatorFor>,
): SellerPlanDeps {
  return {
    store,
    nowMs: () => nowMs,
    cdpConfigured: () => true,
    isOwnWallet: async () => false,
    resolver: null,
    fetchImpl: async () => new Response("ok"),
    rateLimit: allowAll,
    verifyPayment: base.verifyPayment,
    settlePayment: base.settlePayment,
  };
}

async function insertPendingP(store: ReturnType<typeof createMemorySellerPlanStore>, nonceByte: string, payer: string) {
  const nonce = `0x${nonceByte.repeat(32)}` as Hex;
  const key = { network: NETWORK, payer: payer.toLowerCase(), nonce };
  await store.insertReceived({
    network: NETWORK,
    payer: payer.toLowerCase(),
    nonce,
    authHash: `hash-${nonceByte}`,
    host: HOST,
    payTo: PRO_USDC_PAY_TO.toLowerCase(),
    valueAtomic: SELLER_PLAN_TIER_99.amountAtomic,
    tier: "99",
    validAfter: 0,
    validBefore: Math.floor(T0 / 1000) + 600,
  });
  await store.markVerified(key);
  await store.markSettling(key);
  return key;
}

test("API refused at payment_open is remembered and does not settle after earlier payment settles", async () => {
  const store = createMemorySellerPlanStore({ now: () => T0, listedHosts: [HOST] });
  store.proveWithoutTokenHash(HOST);
  store.setReceipt("500000000", "2026-12-20T00:00:00.000Z");
  const chain = new FakeBaseChain(() => Math.floor(T0 / 1000));
  const settles: { key: string; request: number }[] = [];
  const base = facilitatorFor(chain, { mode: "settled", calls: settles, request: 0 });
  const p = await signedHeader("a1");
  await insertPendingP(store, "a1", p.payer);
  const q = await signedHeader("b2", p.payer);
  const post = (header: string) =>
    handleSellerPlan(
      new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
        method: "POST",
        headers: { "PAYMENT-SIGNATURE": header },
      }),
      deps(store, T0, base),
    );
  const refused = await post(q.header);
  const refusedBody = await refused.json();
  assert.equal(refused.status, 409, JSON.stringify(refusedBody));
  assert.equal(refusedBody.error, "seller_plan_payment_open");
  assert.equal(refusedBody.charged, false);
  assert.ok(await store.isBrowserRefusedAuthorization({ network: NETWORK, payer: q.payer, nonce: q.nonce }));
  assert.equal(settles.length, 0);
  await store.finishSettled({ network: NETWORK, payer: p.payer, nonce: p.nonce }, "0xpend", null, false);
  await store.grantIfNeeded({ network: NETWORK, payer: p.payer, nonce: p.nonce }, new Date(T0).toISOString(), 30);
  const resend = await post(q.header);
  const body = await resend.json();
  assert.equal(resend.status, 409, JSON.stringify(body));
  assert.equal(body.error, "seller_plan_signature_refused");
  assert.equal(body.charged, false);
  assert.equal(settles.length, 0);
});

test("API payment_open with refuse remember write failure returns 409 without Retry-After", async () => {
  const store = createMemorySellerPlanStore({ now: () => T0, listedHosts: [HOST] });
  store.proveWithoutTokenHash(HOST);
  store.setReceipt("500000000", "2026-12-20T00:00:00.000Z");
  const fails = { n: 0 };
  const original = store.rememberBrowserRefusedAuthorization.bind(store);
  store.rememberBrowserRefusedAuthorization = async (k) => {
    fails.n++;
    if (fails.n >= 1) throw new Error("disk full");
    return original(k);
  };
  const chain = new FakeBaseChain(() => Math.floor(T0 / 1000));
  const settles: { key: string; request: number }[] = [];
  const base = facilitatorFor(chain, { mode: "settled", calls: settles, request: 0 });
  const p = await signedHeader("f5");
  await insertPendingP(store, "f5", p.payer);
  const q = await signedHeader("f6", p.payer);
  const refused = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: { "PAYMENT-SIGNATURE": q.header },
    }),
    deps(store, T0, base),
  );
  const refusedBody = await refused.json();
  assert.equal(refused.status, 409, JSON.stringify(refusedBody));
  assert.equal(refusedBody.error, "seller_plan_signature_refused");
  assert.equal(refusedBody.charged, false);
  assert.match(String(refusedBody.detail ?? ""), /not used/i);
  assert.equal(refused.headers.get("Retry-After"), null);
  assert.equal(settles.length, 0);
  assert.equal(fails.n, 2);
  const { sellerPlanPayRefusalMessage } = await import("@/lib/billing/seller-plan-browser");
  const page = sellerPlanPayRefusalMessage(refusedBody);
  assert.match(page, /This signature is not used\./);
  assert.match(page, /To pay, sign a new authorization\./);
  assert.doesNotMatch(page, /try again|temporar|same PAYMENT-SIGNATURE/i);
});

test("API refused at payment_open is remembered and does not settle after earlier payment failed", async () => {
  const store = createMemorySellerPlanStore({ now: () => T0, listedHosts: [HOST] });
  store.proveWithoutTokenHash(HOST);
  store.setReceipt("500000000", "2026-12-20T00:00:00.000Z");
  const chain = new FakeBaseChain(() => Math.floor(T0 / 1000));
  const settles: { key: string; request: number }[] = [];
  const base = facilitatorFor(chain, { mode: "settled", calls: settles, request: 0 });
  const p = await signedHeader("c3");
  await insertPendingP(store, "c3", p.payer);
  const q = await signedHeader("d4", p.payer);
  const post = (header: string) =>
    handleSellerPlan(
      new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
        method: "POST",
        headers: { "PAYMENT-SIGNATURE": header },
      }),
      deps(store, T0, base),
    );
  const refused = await post(q.header);
  assert.equal((await refused.json()).error, "seller_plan_payment_open");
  await store.markFailed({ network: NETWORK, payer: p.payer, nonce: p.nonce }, "expired_unused");
  const resend = await post(q.header);
  const body = await resend.json();
  assert.equal(resend.status, 409, JSON.stringify(body));
  assert.equal(body.error, "seller_plan_signature_refused");
  assert.equal(settles.length, 0);
});