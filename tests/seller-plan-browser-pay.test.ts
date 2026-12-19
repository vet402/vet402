// /sellers/plan browser proof and pay (2026-12-19). DB なし。署名はモック。
// Run: env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/seller-plan-browser-pay.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { randomBytes } from "node:crypto";
import { getAddress, type Hex } from "viem";

import { SellerPlanArticle } from "@/app/sellers/plan/page";
import {
  amountAtomicFromSellerPlan402,
  baseChainGateMessage,
  mayRequestPaymentSignature,
  pageAmountMatches402,
  priceLabelFromAtomic,
  SELLER_PLAN_BROWSER_PAY_HEADER,
  sellerPlanBrowserMayConfirmProof,
  sellerPlanBrowserMayIssueProof,
  sellerPlanBrowserPaymentSettled,
  sellerPlanQuoteSafeToSign,
  signSellerPlanPayment,
  SELLER_PLAN_FUNNEL_EVENTS,
  transitionSellerPlanBrowserPhase,
} from "@/lib/billing/seller-plan-browser";
import { SELLER_PLAN_PAY_TO } from "@/lib/billing/seller-plan-terms";
import { sellerPlanPaymentRequired } from "@/lib/billing/seller-plan-core";
import { handleSellerPlan, handleSellerPlanProof, handleSellerPlanProofConfirm } from "@/lib/billing/seller-plan-core";
import { createMemorySellerPlanStore } from "@/lib/billing/seller-plan-memory";
import type { SellerPlanDeps } from "@/lib/billing/seller-plan-core";
import { SELLER_PLAN_PATH, SELLER_PLAN_TIER_99 } from "@/lib/billing/seller-plan-terms";
import { SITE_EVENTS, sellerPlanHostViewHost } from "@/lib/site-events";
import type { EthProvider } from "@/lib/wallet/eip1193";
import { facilitatorFor, FakeBaseChain, headerFor, payer, signAuthorization } from "./helpers/pro-usdc-fakes";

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
  assert.equal(mayRequestPaymentSignature("paid"), false);
  const src = readFileSync("src/components/sellers/SellerPlanBrowserPay.tsx", "utf8");
  assert.match(src, /mayRequestPaymentSignature\(phase\)/);
  assert.match(src, /Confirm the proof before/);
  const payStart = src.indexOf("const pay = useCallback");
  const payEnd = src.indexOf("}, [account, busy, host, loadQuote, phase, quotedAtomic]);");
  assert.ok(payStart > 0 && payEnd > payStart);
  const payBody = src.slice(payStart, payEnd);
  assert.match(payBody, /signSellerPlanPayment/);
  assert.match(payBody, /payInFlight\.current/);
  assert.match(payBody, /transitionSellerPlanBrowserPhase\(p, "pay_settled"\)/);
  assert.match(payBody, /sellerPlanQuoteSafeToSign/);
  assert.match(payBody, /sellerPlanBrowserPaymentSettled/);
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

test("pp2 high: paid is terminal and proof steps cannot move phase backward", () => {
  assert.equal(mayRequestPaymentSignature("paid"), false);
  assert.equal(transitionSellerPlanBrowserPhase("paid", "issue_proof"), "paid");
  assert.equal(transitionSellerPlanBrowserPhase("paid", "confirm_proof"), "paid");
  assert.equal(transitionSellerPlanBrowserPhase("paid", "pay_settled"), "paid");
  assert.equal(transitionSellerPlanBrowserPhase("proven", "issue_proof"), "proven");
  assert.equal(transitionSellerPlanBrowserPhase("proven", "confirm_proof"), "proven");
  assert.equal(transitionSellerPlanBrowserPhase("issued", "confirm_proof"), "proven");
  assert.equal(sellerPlanBrowserMayIssueProof("paid"), false);
  assert.equal(sellerPlanBrowserMayIssueProof("proven"), false);
  assert.equal(sellerPlanBrowserMayConfirmProof("paid", true), false);
  assert.equal(sellerPlanBrowserMayConfirmProof("proven", true), false);
  assert.equal(sellerPlanBrowserMayConfirmProof("issued", true), true);
  const src = readFileSync("src/components/sellers/SellerPlanBrowserPay.tsx", "utf8");
  assert.match(src, /transitionSellerPlanBrowserPhase/);
  assert.match(src, /sellerPlanBrowserMayIssueProof\(phase\)/);
  assert.match(src, /sellerPlanBrowserMayConfirmProof\(phase/);
  assert.match(src, /phase === "paid" \?/);
  assert.match(src, /busy \|\| payInFlight\.current/);
  assert.match(src, /sellerPlanBrowserPayRequestHeaders/);
});

test("pp2: browser pay POST marks the request so a second nonce is not settled", async () => {
  const deps = payDeps();
  const store = deps.store as ReturnType<typeof createMemorySellerPlanStore>;
  const issued = await handleSellerPlanProof(req(SELLER_PLAN_PATH), deps, { host: HOST });
  const { token } = (await issued.json()) as { token: string };
  await handleSellerPlanProofConfirm(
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

  const unsigned = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, { method: "POST" }),
    deps,
  );
  assert.equal(unsigned.status, 402);
  const quoteBody = await unsigned.json();

  const signOnce = async (nonceHex: string) => {
    const nonce = (`0x${nonceHex.repeat(32)}`) as Hex;
    const signed = await signAuthorization({
      nonce,
      value: SELLER_PLAN_TIER_99.amountAtomic,
      validAfter: 0,
      validBefore: Math.floor(T0 / 1000) + 600,
    });
    signed.payload.accepted = quoteBody.accepts[0];
    return headerFor(signed);
  };

  const firstHeader = await signOnce("aa");
  const first = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: { "PAYMENT-SIGNATURE": firstHeader, [SELLER_PLAN_BROWSER_PAY_HEADER]: "1" },
    }),
    deps,
  );
  assert.equal(first.status, 200);
  const firstBody = await first.json();
  assert.equal(firstBody.ok, true);
  assert.equal(store.ledger.length, 1);

  const secondHeader = await signOnce("bb");
  const second = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: { "PAYMENT-SIGNATURE": secondHeader, [SELLER_PLAN_BROWSER_PAY_HEADER]: "1" },
    }),
    deps,
  );
  assert.equal(second.status, 200);
  const secondBody = await second.json();
  assert.equal(secondBody.error, "seller_plan_already_paid");
  assert.equal(secondBody.charged, true);
  assert.equal(store.ledger.length, 1);
  assert.equal(sellerPlanBrowserPaymentSettled(secondBody), true);
});

test("pp2: open payment row blocks a second browser nonce before the first settles", async () => {
  const store = createMemorySellerPlanStore({ now: () => T0 });
  store.setReceipt("500000000", "2026-12-12T00:00:00.000Z");
  const chain = new FakeBaseChain(() => Math.floor(T0 / 1000));
  const base = facilitatorFor(chain, { mode: "unknown_executed", calls: [], request: 0 });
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
  const issued = await handleSellerPlanProof(req(SELLER_PLAN_PATH), deps, { host: HOST });
  const { token } = (await issued.json()) as { token: string };
  await handleSellerPlanProofConfirm(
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
  const signHeader = async (byte: string) => {
    const unsigned = await handleSellerPlan(
      new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, { method: "POST" }),
      deps,
    );
    const quoteBody = await unsigned.json();
    const nonce = (`0x${byte.repeat(32)}`) as Hex;
    const signed = await signAuthorization({
      nonce,
      value: SELLER_PLAN_TIER_99.amountAtomic,
      validAfter: 0,
      validBefore: Math.floor(T0 / 1000) + 600,
    });
    signed.payload.accepted = quoteBody.accepts[0];
    return headerFor(signed);
  };
  const h1 = await signHeader("c1");
  const pay1 = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: { "PAYMENT-SIGNATURE": h1, [SELLER_PLAN_BROWSER_PAY_HEADER]: "1" },
    }),
    deps,
  );
  assert.equal(pay1.status, 503);
  const h2 = await signHeader("c2");
  const pay2 = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: { "PAYMENT-SIGNATURE": h2, [SELLER_PLAN_BROWSER_PAY_HEADER]: "1" },
    }),
    deps,
  );
  assert.equal(pay2.status, 409);
  const body = await pay2.json();
  assert.equal(body.error, "seller_plan_payment_open");
  assert.equal(body.charged, false);
  assert.equal(store.ledger.length, 0);
});

test("r3 medium: quote safe to sign rejects amount above displayed 99 USDC cap", () => {
  const displayAtomic = SELLER_PLAN_TIER_99.amountAtomic;
  const evil = {
    x402Version: 2 as const,
    accepts: [
      {
        scheme: "exact" as const,
        network: "eip155:8453",
        amount: "1000000000000",
        asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        payTo: "0x00000000000000000000000000000000000000bb",
        maxTimeoutSeconds: 120,
        extra: { name: "USD Coin", version: "2" },
      },
    ],
  };
  assert.equal(pageAmountMatches402(displayAtomic, evil), false);
  assert.equal(sellerPlanQuoteSafeToSign(displayAtomic, evil), false);
});

test("r3 medium: payment settled helper rejects 200 with charged false", () => {
  assert.equal(sellerPlanBrowserPaymentSettled({ charged: false }), false);
  assert.equal(sellerPlanBrowserPaymentSettled({}), false);
  assert.equal(sellerPlanBrowserPaymentSettled({ ok: true }), true);
  assert.equal(sellerPlanBrowserPaymentSettled({ charged: true }), true);
  assert.equal(sellerPlanBrowserPaymentSettled({ ok: true, error: "seller_plan_already_paid", charged: true }), true);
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

test("r3 low: signSellerPlanPayment uses accept extra for EIP-712 domain", async () => {
  const quote = {
    tier: "99" as const,
    amountAtomic: SELLER_PLAN_TIER_99.amountAtomic,
    receivedAtomic: "500000000",
    receivedUsd: "500",
    windowEnd: "2026-12-16T00:00:00.000Z",
  };
  const quoteBody = await (await sellerPlanPaymentRequired(HOST, undefined, quote)).json();
  let domainName = "";
  let domainVersion = "";
  const eth: EthProvider = {
    request: async (args) => {
      if (args.method === "eth_signTypedData_v4") {
        const raw = (args.params as [string, string])[1];
        const parsed = JSON.parse(raw) as { domain: { name: string; version: string } };
        domainName = parsed.domain.name;
        domainVersion = parsed.domain.version;
        return "0x" + "44".repeat(65);
      }
      throw new Error("unexpected");
    },
  };
  await signSellerPlanPayment(eth, payer.address, quoteBody, Math.floor(T0 / 1000));
  assert.equal(domainName, "USD Coin");
  assert.equal(domainVersion, "2");
});

test("r3 low: signSellerPlanPayment header verifies on handleSellerPlan", async () => {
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
  assert.equal(sellerPlanQuoteSafeToSign(SELLER_PLAN_TIER_99.amountAtomic, quoteBody), true);
  const eth: EthProvider = {
    request: async (args) => {
      if (args.method === "eth_signTypedData_v4") {
        const raw = (args.params as [string, string])[1];
        const td = JSON.parse(raw) as {
          domain: { name: string; version: string; chainId: number; verifyingContract: Hex };
          message: { from: string; to: string; value: string; validAfter: string; validBefore: string; nonce: Hex };
        };
        return payer.signTypedData({
          domain: td.domain,
          types: {
            TransferWithAuthorization: [
              { name: "from", type: "address" },
              { name: "to", type: "address" },
              { name: "value", type: "uint256" },
              { name: "validAfter", type: "uint256" },
              { name: "validBefore", type: "uint256" },
              { name: "nonce", type: "bytes32" },
            ],
          },
          primaryType: "TransferWithAuthorization",
          message: {
            from: td.message.from as Hex,
            to: td.message.to as Hex,
            value: BigInt(td.message.value),
            validAfter: BigInt(td.message.validAfter),
            validBefore: BigInt(td.message.validBefore),
            nonce: td.message.nonce,
          },
        });
      }
      throw new Error("unexpected");
    },
  };
  const { header, amountAtomic } = await signSellerPlanPayment(eth, payer.address, quoteBody, Math.floor(T0 / 1000));
  assert.equal(amountAtomic, SELLER_PLAN_TIER_99.amountAtomic);
  assert.equal(getAddress(quoteBody.accepts[0].payTo), getAddress(SELLER_PLAN_PAY_TO));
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