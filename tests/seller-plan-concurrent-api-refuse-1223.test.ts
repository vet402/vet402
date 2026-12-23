// 同時 insert で負けた API 署名は 409 で拒否の表に書かれ、勝者の後も再送で settle しない。
// Run: env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/seller-plan-concurrent-api-refuse-1223.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import type { Hex } from "viem";
import { getAddress } from "viem";
import { createProUsdcChainResolver } from "@/lib/billing/pro-usdc-chain-resolver";
import { handleSellerPlan, type SellerPlanDeps } from "@/lib/billing/seller-plan-core";
import { createMemorySellerPlanStore } from "@/lib/billing/seller-plan-memory";
import { SELLER_PLAN_PATH, SELLER_PLAN_TIER_99 } from "@/lib/billing/seller-plan-terms";
import { paymentRequirements } from "@/lib/x402/base-usdc";
import { PRO_USDC_PAY_TO } from "@/lib/billing/pro-usdc-plan";
import { FakeBaseChain, facilitatorFor, headerFor, payer, signAuthorization } from "./helpers/pro-usdc-fakes";

const T0 = Date.parse("2026-12-20T00:00:00.000Z");
const HOST = "shop.example";
const N1 = `0x${"e1".repeat(32)}`;
const N2 = `0x${"e2".repeat(32)}`;

const allowAll = async (_key: string, limit: number) => ({ allowed: true, limit, remaining: limit, resetAt: 0 });

async function sig(nonce: string) {
  const s = await signAuthorization({
    nonce: nonce as Hex,
    validAfter: Math.floor(T0 / 1000) - 600,
    validBefore: Math.floor(T0 / 1000) + 600,
    value: SELLER_PLAN_TIER_99.amountAtomic,
    to: getAddress(PRO_USDC_PAY_TO),
  });
  s.payload.accepted = paymentRequirements({ amount: SELLER_PLAN_TIER_99.amountAtomic, payTo: getAddress(PRO_USDC_PAY_TO) });
  return headerFor(s);
}

test("memory: concurrent API signatures — loser is refused and does not settle on resend", async () => {
  const store = createMemorySellerPlanStore({ now: () => T0, listedHosts: [HOST] });
  store.proveWithoutTokenHash(HOST);
  store.setReceipt("500000000", "2026-12-20T00:00:00.000Z");
  const chain = new FakeBaseChain(() => Math.floor(T0 / 1000));
  const settles: { key: string; request: number }[] = [];
  const base = facilitatorFor(chain, { mode: "slow_settled", slowMs: 200, calls: settles, request: 0 });
  const verify = base.verifyPayment!;
  const deps: SellerPlanDeps = {
    store,
    nowMs: () => T0,
    cdpConfigured: () => true,
    isOwnWallet: async () => false,
    resolver: createProUsdcChainResolver(chain),
    fetchImpl: async () => new Response("ok"),
    rateLimit: allowAll,
    verifyPayment: (async (...args) => {
      await new Promise((r) => setTimeout(r, 120));
      return verify(...args);
    }) as SellerPlanDeps["verifyPayment"],
    settlePayment: base.settlePayment,
  };
  const hA = await sig(N1);
  const hB = await sig(N2);
  const post = (header: string) =>
    handleSellerPlan(
      new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
        method: "POST",
        headers: { "PAYMENT-SIGNATURE": header },
      }),
      deps,
    );
  const [a, b] = await Promise.all([post(hA), post(hB)]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  const refused = a.status === 409 ? a : b;
  assert.equal((await refused.clone().json()).error, "seller_plan_payment_open");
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
  const resend = await post(loserHeader);
  const body = await resend.json();
  assert.equal(resend.status, 409, JSON.stringify(body));
  assert.equal(body.error, "seller_plan_signature_refused");
  assert.equal(settles.length, 1);
});