// /sellers/plan browser proof and pay (2026-12-19). DB なし。署名はモック。
// Run: env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/seller-plan-browser-pay.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { randomBytes } from "node:crypto";
import type { Hex } from "viem";

import { SellerPlanArticle } from "@/app/sellers/plan/page";
import {
  amountAtomicFromSellerPlan402,
  baseChainGateMessage,
  mayRequestPaymentSignature,
  pageAmountMatches402,
  priceLabelFromAtomic,
  signSellerPlanPayment,
  SELLER_PLAN_FUNNEL_EVENTS,
} from "@/lib/billing/seller-plan-browser";
import { sellerPlanPaymentRequired } from "@/lib/billing/seller-plan-core";
import { handleSellerPlan, handleSellerPlanProof, handleSellerPlanProofConfirm } from "@/lib/billing/seller-plan-core";
import { createMemorySellerPlanStore } from "@/lib/billing/seller-plan-memory";
import type { SellerPlanDeps } from "@/lib/billing/seller-plan-core";
import { SELLER_PLAN_PATH, SELLER_PLAN_TIER_99 } from "@/lib/billing/seller-plan-terms";
import { SITE_EVENTS, sellerPlanHostViewHost } from "@/lib/site-events";
import type { EthProvider } from "@/lib/wallet/eip1193";
import { facilitatorFor, FakeBaseChain, headerFor, signAuthorization } from "./helpers/pro-usdc-fakes";

const HOST = "shop.example";
const T0 = Date.parse("2026-12-12T00:00:00.000Z");

function req(path: string) {
  return new NextRequest(`https://vet402.com${path}`, { method: "POST", headers: { "content-type": "application/json" } });
}

const allowAll = async (_key: string, limit: number) => ({ allowed: true, limit, remaining: limit, resetAt: 0 });

function payDeps(): SellerPlanDeps {
  const store = createMemorySellerPlanStore({ now: () => T0 });
  store.setReceipt("500000000", "2026-12-12T00:00:00.000Z");
  const chain = new FakeBaseChain(() => Math.floor(T0 / 1000));
  const base = facilitatorFor(chain, { mode: "settled", calls: [], request: 0 });
  return {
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
}

test("mayRequestPaymentSignature: unproven host never asks for a signature", () => {
  assert.equal(mayRequestPaymentSignature("idle"), false);
  assert.equal(mayRequestPaymentSignature("issued"), false);
  assert.equal(mayRequestPaymentSignature("proven"), true);
  const src = readFileSync("src/components/sellers/SellerPlanBrowserPay.tsx", "utf8");
  assert.match(src, /mayRequestPaymentSignature\(phase\)/);
  assert.match(src, /Confirm the proof before/);
  const payStart = src.indexOf("const pay = useCallback");
  const payEnd = src.indexOf("}, [account, host, loadQuote, phase]);");
  assert.ok(payStart > 0 && payEnd > payStart);
  assert.match(src.slice(payStart, payEnd), /signSellerPlanPayment/);
});

test("Base chain gate blocks signing before payment", () => {
  assert.equal(baseChainGateMessage(8453), null);
  assert.match(baseChainGateMessage(1)!, /chain id 8453/);
  assert.match(baseChainGateMessage(1)!, /chain id 1/);
  assert.ok(baseChainGateMessage(null));
});

test("page price label matches the 402 accepts amount for the host", async () => {
  const quote = {
    tier: "99" as const,
    amountAtomic: SELLER_PLAN_TIER_99.amountAtomic,
    receivedAtomic: "500000000",
    receivedUsd: "500",
    windowEnd: "2026-12-16T00:00:00.000Z",
  };
  const res = sellerPlanPaymentRequired(HOST, undefined, quote);
  const body = await res.json();
  const atomic = amountAtomicFromSellerPlan402(body);
  assert.equal(atomic, SELLER_PLAN_TIER_99.amountAtomic);
  const label = priceLabelFromAtomic(atomic!);
  assert.equal(label, "99.000000 USDC");
  assert.equal(pageAmountMatches402(atomic!, body), true);
  assert.equal(pageAmountMatches402("29000000", body), false);
});

test("proven host: one mocked wallet signature verifies on the server", async () => {
  const deps = payDeps();
  const issued = await handleSellerPlanProof(req(SELLER_PLAN_PATH), deps, { host: HOST });
  const { token } = (await issued.json()) as { token: string };
  const confirmed = await handleSellerPlanProofConfirm(
    req(SELLER_PLAN_PATH),
    {
      ...deps,
      fetchImpl: async (url) => {
        assert.equal(url, `https://${HOST}/.well-known/vet402-seller-plan`);
        return new Response(token);
      },
    },
    { host: HOST },
  );
  assert.equal(confirmed.status, 200);

  const unsigned = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, { method: "POST" }),
    deps,
  );
  assert.equal(unsigned.status, 402);
  const quoteBody = await unsigned.json();
  const nowSec = Math.floor(T0 / 1000);
  const nonce = (`0x${randomBytes(32).toString("hex")}`) as Hex;
  const signed = await signAuthorization({
    nonce,
    value: SELLER_PLAN_TIER_99.amountAtomic,
    validAfter: 0,
    validBefore: nowSec + 600,
  });
  signed.payload.accepted = quoteBody.accepts[0];
  const header = headerFor(signed);
  const auth = signed.payload.payload.authorization as { value: string };
  assert.equal(auth.value, SELLER_PLAN_TIER_99.amountAtomic);
  const paid = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: { "PAYMENT-SIGNATURE": header },
    }),
    deps,
  );
  assert.notEqual(paid.status, 403);
  const paidBody = await paid.json();
  assert.notEqual(paidBody.error, "host_not_proven");
});

test("mock wallet signs once through signSellerPlanPayment", async () => {
  const quote = {
    tier: "99" as const,
    amountAtomic: SELLER_PLAN_TIER_99.amountAtomic,
    receivedAtomic: "500000000",
    receivedUsd: "500",
    windowEnd: "2026-12-16T00:00:00.000Z",
  };
  const quoteRes = sellerPlanPaymentRequired(HOST, undefined, quote);
  const quoteBody = await quoteRes.json();
  let signCalls = 0;
  const eth: EthProvider = {
    request: async (args) => {
      if (args.method === "eth_signTypedData_v4") {
        signCalls += 1;
        return "0x" + "22".repeat(65);
      }
      throw new Error("unexpected");
    },
  };
  await signSellerPlanPayment(eth, "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", quoteBody, Math.floor(T0 / 1000));
  assert.equal(signCalls, 1);
});

test("funnel events are listed and stored per host on /sellers/plan", async () => {
  for (const name of Object.values(SELLER_PLAN_FUNNEL_EVENTS)) {
    assert.ok(SITE_EVENTS.includes(name as (typeof SITE_EVENTS)[number]), name);
  }
  assert.equal(sellerPlanHostViewHost("/sellers/plan", HOST), HOST);
  const funnelSrc = readFileSync("src/components/sellers/SellerPlanBrowserPay.tsx", "utf8");
  assert.match(funnelSrc, /funnelEvent\("proofIssued"/);
  assert.match(funnelSrc, /funnelEvent\("proofConfirmed"/);
  assert.match(funnelSrc, /funnelEvent\("paid"/);
});

test("plan page wires the browser pay component when ?host= is set", () => {
  const plan = readFileSync("src/app/sellers/plan/page.tsx", "utf8");
  assert.match(plan, /initialHost \? <SellerPlanBrowserPay host=\{initialHost\} \/>/);
  const html = renderToStaticMarkup(createElement(SellerPlanArticle, { initialHost: HOST }));
  assert.doesNotMatch(html, /\bx402\b/i);
});

test("existing seller-plan API flow still answers unsigned catalog 402", async () => {
  const res = await handleSellerPlan(new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}`, { method: "POST" }), payDeps());
  assert.equal(res.status, 402);
});