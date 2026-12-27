// /sellers/plan browser proof and pay (2026-12-19). DB なし。署名はモック。
// Run: env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/seller-plan-browser-pay.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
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
  sellerPlanBrowserPaymentStorageKey,
  sellerPlanQuoteSafeToSign,
  signSellerPlanPayment,
  SELLER_PLAN_FUNNEL_EVENTS,
  transitionSellerPlanBrowserPhase,
} from "@/lib/billing/seller-plan-browser";
import { SELLER_PLAN_PAY_TO } from "@/lib/billing/seller-plan-terms";
import { sellerPlanPaymentRequired } from "@/lib/billing/seller-plan-core";
import { handleSellerPlan, handleSellerPlanProof, handleSellerPlanProofConfirm } from "@/lib/billing/seller-plan-core";
import {
  handleSellerPlanGrantStatusHttp,
  handleSellerPlanHttp,
  handleSellerPlanProofConfirmHttp,
  resetSellerPlanSchemaReadyForTest,
} from "@/lib/billing/seller-plan-handler";
import { createMemorySellerPlanStore } from "@/lib/billing/seller-plan-memory";
import type { SellerPlanDeps } from "@/lib/billing/seller-plan-core";
import { SELLER_PLAN_PATH, SELLER_PLAN_TIER_29, SELLER_PLAN_TIER_99 } from "@/lib/billing/seller-plan-terms";
import { SITE_EVENTS, sellerPlanHostViewHost } from "@/lib/site-events";
import { __setDbForTests } from "@/lib/db/client";
import { setAfterResponseSchedulerForTest } from "@/lib/util/after-response";
import type { EthProvider } from "@/lib/wallet/eip1193";
import { facilitatorFor, FakeBaseChain, headerFor, payer, signAuthorization } from "./helpers/pro-usdc-fakes";

afterEach(() => {
  setAfterResponseSchedulerForTest(null);
  __setDbForTests(null);
  resetSellerPlanSchemaReadyForTest();
});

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
  const payEnd = src.indexOf("}, [account, busy, host, phase, proofReissueRequired, provider, quotedAtomic, signatureHeld, statusUnknown, token]);");
  assert.match(src, /heldPaymentHeader/);
  assert.ok(payStart > 0 && payEnd > payStart);
  const payBody = src.slice(payStart, payEnd);
  assert.match(payBody, /runSellerPlanBrowserPay/);
  assert.match(payBody, /payInFlight\.current/);
  assert.match(payBody, /sellerPlanBrowserPhaseAfterHostAsync/);
  const browserSrc = readFileSync("src/lib/billing/seller-plan-browser.ts", "utf8");
  assert.match(browserSrc, /signSellerPlanPayment/);
  assert.match(browserSrc, /sellerPlanQuoteSafeToSign/);
  assert.match(browserSrc, /sellerPlanBrowserPaymentSettled/);
});

test("Base chain gate blocks signing before payment", () => {
  assert.equal(baseChainGateMessage(8453), null);
  assert.match(baseChainGateMessage(1)!, /chain id 8453/);
  assert.match(baseChainGateMessage(1)!, /chain id 1\b/);
  assert.match(baseChainGateMessage(1)!, /Approve the switch to Base/);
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
  assert.match(src, /sellerPlanBrowserPhaseAfterHostAsync/);
  assert.match(src, /sellerPlanBrowserMayIssueProof\(phase\)/);
  assert.match(src, /sellerPlanBrowserMayConfirmProof\(phase/);
  assert.match(src, /phase === "paid" \?/);
  assert.match(src, /busy \|\| payInFlight\.current/);
  assert.match(src, /runSellerPlanBrowserPay/);
  const browserSrc = readFileSync("src/lib/billing/seller-plan-browser.ts", "utf8");
  assert.match(browserSrc, /sellerPlanBrowserPayRequestHeaders/);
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
  assert.equal(secondBody.charged, false);
  assert.equal(store.ledger.length, 1);
  assert.equal(sellerPlanBrowserPaymentSettled(secondBody), false);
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
  assert.equal(sellerPlanBrowserPaymentSettled({ ok: true, error: "seller_plan_already_paid", charged: false }), false);
  assert.equal(sellerPlanBrowserPaymentSettled({ ok: true, error: "seller_plan_already_paid", charged: true }), false);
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
  const store = deps.store as ReturnType<typeof createMemorySellerPlanStore>;
  const paid = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: { "PAYMENT-SIGNATURE": header },
    }),
    deps,
  );
  const paidBody = await paid.json();
  assert.equal(paid.status, 200, JSON.stringify(paidBody));
  assert.equal(paidBody.charged, true);
  assert.equal(store.ledger.length, 1);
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

async function proveHost(deps: SellerPlanDeps, host = HOST) {
  const issued = await handleSellerPlanProof(req(SELLER_PLAN_PATH), deps, { host });
  const { token } = (await issued.json()) as { token: string };
  await handleSellerPlanProofConfirm(
    req(SELLER_PLAN_PATH),
    {
      ...deps,
      fetchImpl: async (url) => {
        assert.equal(url, `https://${host}/.well-known/vet402-seller-plan`);
        return new Response(token);
      },
    },
    { host },
  );
}

async function quoteHost(deps: SellerPlanDeps, host = HOST) {
  const unsigned = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(host)}`, { method: "POST" }),
    deps,
  );
  assert.equal(unsigned.status, 402);
  return unsigned.json();
}

async function signedHeader(quoteBody: { accepts: unknown[] }, nonceByte: string, amount: string, nowMs: number) {
  const nonce = (`0x${nonceByte.repeat(32)}`) as Hex;
  const signed = await signAuthorization({
    nonce,
    value: amount,
    validAfter: 0,
    validBefore: Math.floor(nowMs / 1000) + 600,
  });
  signed.payload.accepted = quoteBody.accepts[0] as (typeof signed.payload)["accepted"];
  return headerFor(signed);
}

test("valid grant: browser pay asks the server first and does not call the sign function", async () => {
  const { runSellerPlanBrowserPay } = await import("@/lib/billing/seller-plan-browser");
  let signCalls = 0;
  const fetchCalls: string[] = [];
  const result = await runSellerPlanBrowserPay({
    host: HOST,
    account: payer.address,
    phase: "proven",
    displayAtomic: SELLER_PLAN_TIER_99.amountAtomic,
    fetchImpl: async (url, init) => {
      fetchCalls.push(`${init?.method ?? "GET"} ${String(url)}`);
      if ((init?.method ?? "GET") === "GET") {
        return Response.json({
          host: HOST,
          active: true,
        });
      }
      throw new Error("payment POST must not run when the grant is active");
    },
    signPayment: async () => {
      signCalls += 1;
      return { header: "should-not-sign", amountAtomic: SELLER_PLAN_TIER_99.amountAtomic };
    },
  });
  assert.equal(signCalls, 0);
  assert.equal(result.kind, "active");
  if (result.kind === "active") {
    assert.equal(result.periodEnd, undefined);
    assert.match(result.message, /active/);
  }
  assert.equal(fetchCalls.some((c) => c.startsWith("GET ")), true);
  assert.equal(fetchCalls.some((c) => c.startsWith("POST ")), false);
});

test("expired grant: browser payment settles and period_end moves forward", async () => {
  let now = T0;
  const store = createMemorySellerPlanStore({ now: () => now });
  store.setReceipt("500000000", "2026-12-12T00:00:00.000Z");
  const chain = new FakeBaseChain(() => Math.floor(now / 1000));
  const base = facilitatorFor(chain, { mode: "settled", calls: [], request: 0 });
  const deps: SellerPlanDeps = {
    store,
    nowMs: () => now,
    verifyPayment: base.verifyPayment,
    settlePayment: base.settlePayment,
    cdpConfigured: () => true,
    isOwnWallet: async () => false,
    resolver: null,
    fetchImpl: async () => new Response("nope", { status: 404 }),
    rateLimit: allowAll,
  };
  await proveHost(deps);
  const firstQuote = await quoteHost(deps);
  const first = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: {
        "PAYMENT-SIGNATURE": await signedHeader(firstQuote, "e1", SELLER_PLAN_TIER_99.amountAtomic, now),
        [SELLER_PLAN_BROWSER_PAY_HEADER]: "1",
      },
    }),
    deps,
  );
  assert.equal(first.status, 200);
  const firstBody = await first.json();
  const firstEnd = firstBody.period_end as string;
  now = Date.parse(firstEnd) + 1000;
  const laterQuote = await quoteHost(deps);
  const renew = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: {
        "PAYMENT-SIGNATURE": await signedHeader(laterQuote, "e2", SELLER_PLAN_TIER_99.amountAtomic, now),
        [SELLER_PLAN_BROWSER_PAY_HEADER]: "1",
      },
    }),
    deps,
  );
  const renewBody = await renew.json();
  assert.equal(renew.status, 200, JSON.stringify(renewBody));
  assert.equal(renewBody.ok, true);
  assert.equal(store.ledger.length, 2);
  assert.ok(Date.parse(renewBody.period_end) > Date.parse(firstEnd));
});

test("unsettled already-paid response is charged false and is not treated as a new settlement", async () => {
  const deps = payDeps();
  const store = deps.store as ReturnType<typeof createMemorySellerPlanStore>;
  await proveHost(deps);
  const quoteBody = await quoteHost(deps);
  const first = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: {
        "PAYMENT-SIGNATURE": await signedHeader(quoteBody, "f1", SELLER_PLAN_TIER_99.amountAtomic, T0),
        [SELLER_PLAN_BROWSER_PAY_HEADER]: "1",
      },
    }),
    deps,
  );
  assert.equal(first.status, 200);
  const secondHeader = await signedHeader(quoteBody, "f2", SELLER_PLAN_TIER_99.amountAtomic, T0);
  const second = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: { "PAYMENT-SIGNATURE": secondHeader, [SELLER_PLAN_BROWSER_PAY_HEADER]: "1" },
    }),
    deps,
  );
  const body = await second.json();
  assert.equal(body.charged, false);
  assert.equal(store.ledger.length, 1);
  const reuse = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: { "PAYMENT-SIGNATURE": secondHeader },
    }),
    deps,
  );
  const reuseBody = await reuse.json();
  assert.equal(reuse.status, 409, JSON.stringify(reuseBody));
  assert.equal(reuseBody.error, "seller_plan_signature_refused");
  assert.equal(store.ledger.length, 1);
});

test("pp11: browser-refused nonce cannot settle on headerless POST", async () => {
  const deps = payDeps();
  const store = deps.store as ReturnType<typeof createMemorySellerPlanStore>;
  await proveHost(deps);
  const quoteBody = await quoteHost(deps);
  const first = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: {
        "PAYMENT-SIGNATURE": await signedHeader(quoteBody, "aa", SELLER_PLAN_TIER_99.amountAtomic, T0),
        [SELLER_PLAN_BROWSER_PAY_HEADER]: "1",
      },
    }),
    deps,
  );
  assert.equal(first.status, 200);
  assert.equal(store.ledger.length, 1);
  const refusedHeader = await signedHeader(quoteBody, "ab", SELLER_PLAN_TIER_99.amountAtomic, T0);
  const refused = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: { "PAYMENT-SIGNATURE": refusedHeader, [SELLER_PLAN_BROWSER_PAY_HEADER]: "1" },
    }),
    deps,
  );
  const refusedBody = await refused.json();
  assert.equal(refusedBody.error, "seller_plan_already_paid");
  assert.equal(refusedBody.charged, false);
  assert.equal(store.ledger.length, 1);
  const extend = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: { "PAYMENT-SIGNATURE": refusedHeader },
    }),
    deps,
  );
  const extendBody = await extend.json();
  assert.equal(extend.status, 409, JSON.stringify(extendBody));
  assert.equal(extendBody.error, "seller_plan_signature_refused");
  assert.equal(store.ledger.length, 1);
});

test("sessionStorage does not keep PAYMENT-SIGNATURE and clears a leftover value", async () => {
  const { sellerPlanBrowserForgetStoredSignature } = await import("@/lib/billing/seller-plan-browser");
  const mem = new Map<string, string>();
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      mem.set(k, v);
    },
    removeItem: (k: string) => {
      mem.delete(k);
    },
  };
  const key = sellerPlanBrowserPaymentStorageKey(HOST);
  storage.setItem(key, "old-payment-signature");
  sellerPlanBrowserForgetStoredSignature(HOST, storage);
  assert.equal(storage.getItem(key), null);
  const src = readFileSync("src/components/sellers/SellerPlanBrowserPay.tsx", "utf8");
  assert.equal(src.includes("sessionStorage.setItem"), false);
  assert.match(src, /sellerPlanBrowserForgetStoredSignature/);
});

test("signSellerPlanPayment refuses a payTo that is not the public receiver", async () => {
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
  const evil = {
    x402Version: 2 as const,
    accepts: [
      {
        scheme: "exact" as const,
        network: "eip155:8453",
        amount: SELLER_PLAN_TIER_99.amountAtomic,
        asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        payTo: "0x00000000000000000000000000000000000000bb",
        maxTimeoutSeconds: 120,
        extra: { name: "USD Coin", version: "2" },
      },
    ],
  };
  await assert.rejects(() => signSellerPlanPayment(eth, payer.address, evil, Math.floor(T0 / 1000)));
  assert.equal(signCalls, 0);
});

test("signSellerPlanPayment refuses an amount above the seller plan cap", async () => {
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
  const evil = {
    x402Version: 2 as const,
    accepts: [
      {
        scheme: "exact" as const,
        network: "eip155:8453",
        amount: "300000000",
        asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        payTo: SELLER_PLAN_PAY_TO,
        maxTimeoutSeconds: 120,
        extra: { name: "USD Coin", version: "2" },
      },
    ],
  };
  await assert.rejects(() => signSellerPlanPayment(eth, payer.address, evil, Math.floor(T0 / 1000)));
  assert.equal(signCalls, 0);
});

test("atomic mismatch 99.0 vs 99000000 keeps the browser settle gate closed", async () => {
  const { sellerPlanAtomicAmountsEqual } = await import("@/lib/billing/seller-plan-browser");
  assert.equal(sellerPlanAtomicAmountsEqual("99.0", "99000000"), false);
  assert.equal(sellerPlanAtomicAmountsEqual("99000000", "99000000"), true);
  const deps = payDeps();
  const store = deps.store as ReturnType<typeof createMemorySellerPlanStore>;
  await proveHost(deps);
  const quote99 = await quoteHost(deps);
  const first = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: {
        "PAYMENT-SIGNATURE": await signedHeader(quote99, "a1", SELLER_PLAN_TIER_99.amountAtomic, T0),
        [SELLER_PLAN_BROWSER_PAY_HEADER]: "1",
      },
    }),
    deps,
  );
  assert.equal(first.status, 200);
  store.setReceipt("0", "2026-12-12T00:00:00.000Z");
  const quote29 = await quoteHost(deps);
  assert.equal(quote29.accepts[0].amount, SELLER_PLAN_TIER_29.amountAtomic);
  const second = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: {
        "PAYMENT-SIGNATURE": await signedHeader(quote29, "a2", SELLER_PLAN_TIER_29.amountAtomic, T0),
        [SELLER_PLAN_BROWSER_PAY_HEADER]: "1",
      },
    }),
    deps,
  );
  const body = await second.json();
  assert.equal(body.charged, false);
  assert.equal(store.ledger.length, 1);
});

test("headerless API extend still adds 30 days after a browser payment", async () => {
  const deps = payDeps();
  const store = deps.store as ReturnType<typeof createMemorySellerPlanStore>;
  await proveHost(deps);
  const quoteBody = await quoteHost(deps);
  const first = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: {
        "PAYMENT-SIGNATURE": await signedHeader(quoteBody, "b1", SELLER_PLAN_TIER_99.amountAtomic, T0),
        [SELLER_PLAN_BROWSER_PAY_HEADER]: "1",
      },
    }),
    deps,
  );
  const firstBody = await first.json();
  const second = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: {
        "PAYMENT-SIGNATURE": await signedHeader(quoteBody, "b2", SELLER_PLAN_TIER_99.amountAtomic, T0),
      },
    }),
    deps,
  );
  const secondBody = await second.json();
  assert.equal(second.status, 200, JSON.stringify(secondBody));
  assert.equal(secondBody.extended, true);
  assert.equal(Date.parse(secondBody.period_end) - Date.parse(firstBody.period_end), 30 * 24 * 60 * 60 * 1000);
  assert.equal(store.ledger.length, 2);
});

test("GET seller-plan status is read-only and reports an active grant", async () => {
  const { handleSellerPlanGrantStatus } = await import("@/lib/billing/seller-plan-core");
  const deps = payDeps();
  await proveHost(deps);
  const quoteBody = await quoteHost(deps);
  const paid = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: {
        "PAYMENT-SIGNATURE": await signedHeader(quoteBody, "c1", SELLER_PLAN_TIER_99.amountAtomic, T0),
        [SELLER_PLAN_BROWSER_PAY_HEADER]: "1",
      },
    }),
    deps,
  );
  assert.equal(paid.status, 200);
  const paidBody = await paid.json();
  const issued = await handleSellerPlanProof(req(SELLER_PLAN_PATH), deps, { host: HOST });
  const { token } = (await issued.json()) as { token: string };
  await handleSellerPlanProofConfirm(
    req(SELLER_PLAN_PATH),
    {
      ...deps,
      fetchImpl: async () => new Response(token),
    },
    { host: HOST },
  );
  const status = await handleSellerPlanGrantStatus(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "GET",
      headers: { "x-vet402-seller-plan-proof": token },
    }),
    deps,
  );
  const body = await status.json();
  assert.equal(status.status, 200);
  assert.equal(body.active, true);
  assert.equal(body.period_end, undefined);
  assert.equal(body.tier, undefined);
  assert.equal(body.amountAtomic, undefined);
  assert.match(status.headers.get("cache-control") ?? "", /no-store/);
  assert.match(status.headers.get("vary") ?? "", /x-vet402-seller-plan-proof/i);
  const store = deps.store as ReturnType<typeof createMemorySellerPlanStore>;
  assert.equal(store.ledger.length, 1);
  void paidBody;
});

test("empty display amount does not call the sign function", async () => {
  const { runSellerPlanBrowserPay } = await import("@/lib/billing/seller-plan-browser");
  let signCalls = 0;
  const quoteBody = {
    x402Version: 2 as const,
    accepts: [
      {
        scheme: "exact" as const,
        network: "eip155:8453",
        amount: SELLER_PLAN_TIER_99.amountAtomic,
        asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        payTo: SELLER_PLAN_PAY_TO,
        maxTimeoutSeconds: 120,
        extra: { name: "USD Coin", version: "2" },
      },
    ],
  };
  const result = await runSellerPlanBrowserPay({
    host: HOST,
    account: payer.address,
    phase: "proven",
    displayAtomic: "",
    eth: {
      request: async () => {
        throw new Error("wallet must not be asked to sign");
      },
    },
    fetchImpl: async (_url, init) => {
      if ((init?.method ?? "GET") === "GET") {
        return Response.json({ host: HOST, amountAtomic: SELLER_PLAN_TIER_99.amountAtomic });
      }
      return Response.json(quoteBody, { status: 402 });
    },
    signPayment: async () => {
      signCalls += 1;
      return { header: "should-not-sign", amountAtomic: SELLER_PLAN_TIER_99.amountAtomic };
    },
  });
  assert.equal(signCalls, 0);
  assert.equal(result.kind, "error");
});

test("missing display amount does not treat the 402 amount as a match and does not sign", async () => {
  const { runSellerPlanBrowserPay } = await import("@/lib/billing/seller-plan-browser");
  let signCalls = 0;
  const quoteBody = {
    x402Version: 2 as const,
    accepts: [
      {
        scheme: "exact" as const,
        network: "eip155:8453",
        amount: SELLER_PLAN_TIER_99.amountAtomic,
        asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        payTo: SELLER_PLAN_PAY_TO,
        maxTimeoutSeconds: 120,
        extra: { name: "USD Coin", version: "2" },
      },
    ],
  };
  const result = await runSellerPlanBrowserPay({
    host: HOST,
    account: payer.address,
    phase: "proven",
    displayAtomic: null,
    eth: {
      request: async () => {
        throw new Error("wallet must not be asked to sign");
      },
    },
    fetchImpl: async (_url, init) => {
      if ((init?.method ?? "GET") === "GET") {
        return Response.json({ host: HOST, amountAtomic: SELLER_PLAN_TIER_99.amountAtomic });
      }
      return Response.json(quoteBody, { status: 402 });
    },
    signPayment: async () => {
      signCalls += 1;
      return { header: "should-not-sign", amountAtomic: SELLER_PLAN_TIER_99.amountAtomic };
    },
  });
  assert.equal(signCalls, 0);
  assert.equal(result.kind, "error");
});

test("maxTimeoutSeconds 86400 caps validBefore at 900 seconds from now", async () => {
  const quoteBody = {
    x402Version: 2 as const,
    accepts: [
      {
        scheme: "exact" as const,
        network: "eip155:8453",
        amount: SELLER_PLAN_TIER_99.amountAtomic,
        asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        payTo: SELLER_PLAN_PAY_TO,
        maxTimeoutSeconds: 86400,
        extra: { name: "USD Coin", version: "2" },
      },
    ],
  };
  const nowSec = Math.floor(T0 / 1000);
  let validBefore = 0;
  const eth: EthProvider = {
    request: async (args) => {
      if (args.method === "eth_signTypedData_v4") {
        const parsed = JSON.parse((args.params as [string, string])[1]) as { message: { validBefore: string } };
        validBefore = Number(parsed.message.validBefore);
        return "0x" + "22".repeat(65);
      }
      throw new Error("unexpected");
    },
  };
  await signSellerPlanPayment(eth, payer.address, quoteBody, nowSec);
  assert.equal(validBefore - nowSec, 900);
  assert.ok(validBefore > nowSec);
});

test("maxTimeoutSeconds 60 keeps validBefore within 60 seconds of now", async () => {
  const quoteBody = {
    x402Version: 2 as const,
    accepts: [
      {
        scheme: "exact" as const,
        network: "eip155:8453",
        amount: SELLER_PLAN_TIER_99.amountAtomic,
        asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        payTo: SELLER_PLAN_PAY_TO,
        maxTimeoutSeconds: 60,
        extra: { name: "USD Coin", version: "2" },
      },
    ],
  };
  const nowSec = Math.floor(T0 / 1000);
  let validBefore = 0;
  const eth: EthProvider = {
    request: async (args) => {
      if (args.method === "eth_signTypedData_v4") {
        const parsed = JSON.parse((args.params as [string, string])[1]) as { message: { validBefore: string } };
        validBefore = Number(parsed.message.validBefore);
        return "0x" + "22".repeat(65);
      }
      throw new Error("unexpected");
    },
  };
  await signSellerPlanPayment(eth, payer.address, quoteBody, nowSec);
  assert.ok(validBefore - nowSec <= 60);
  assert.ok(validBefore > nowSec);
});

test("missing maxTimeoutSeconds uses a short default window", async () => {
  const quoteBody = {
    x402Version: 2 as const,
    accepts: [
      {
        scheme: "exact" as const,
        network: "eip155:8453",
        amount: SELLER_PLAN_TIER_99.amountAtomic,
        asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        payTo: SELLER_PLAN_PAY_TO,
        extra: { name: "USD Coin", version: "2" },
      },
    ],
  };
  const nowSec = Math.floor(T0 / 1000);
  let validBefore = 0;
  const eth: EthProvider = {
    request: async (args) => {
      if (args.method === "eth_signTypedData_v4") {
        const parsed = JSON.parse((args.params as [string, string])[1]) as { message: { validBefore: string } };
        validBefore = Number(parsed.message.validBefore);
        return "0x" + "22".repeat(65);
      }
      throw new Error("unexpected");
    },
  };
  await signSellerPlanPayment(eth, payer.address, quoteBody, nowSec);
  assert.ok(validBefore - nowSec <= 300);
  assert.ok(validBefore > nowSec);
});

test("GET seller-plan without proof returns only the public plan amount", async () => {
  const { handleSellerPlanGrantStatus } = await import("@/lib/billing/seller-plan-core");
  const deps = payDeps();
  await proveHost(deps);
  const quoteBody = await quoteHost(deps);
  const paid = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: {
        "PAYMENT-SIGNATURE": await signedHeader(quoteBody, "91", SELLER_PLAN_TIER_99.amountAtomic, T0),
        [SELLER_PLAN_BROWSER_PAY_HEADER]: "1",
      },
    }),
    deps,
  );
  assert.equal(paid.status, 200);
  const status = await handleSellerPlanGrantStatus(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, { method: "GET" }),
    deps,
  );
  const body = await status.json();
  assert.equal(status.status, 200);
  assert.equal(body.amountAtomic, SELLER_PLAN_TIER_99.amountAtomic);
  assert.equal(body.tier, undefined);
  assert.equal(body.period_end, undefined);
  assert.equal(body.active, undefined);
  assert.match(status.headers.get("cache-control") ?? "", /no-store/);
  assert.match(status.headers.get("vary") ?? "", /x-vet402-seller-plan-proof/i);
  const store = deps.store as ReturnType<typeof createMemorySellerPlanStore>;
  assert.equal(store.ledger.length, 1);
});

test("GET seller-plan with the host proof token returns only whether payment is needed", async () => {
  const { handleSellerPlanGrantStatus } = await import("@/lib/billing/seller-plan-core");
  const deps = payDeps();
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
  const quoteBody = await quoteHost(deps);
  const paid = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: {
        "PAYMENT-SIGNATURE": await signedHeader(quoteBody, "92", SELLER_PLAN_TIER_99.amountAtomic, T0),
        [SELLER_PLAN_BROWSER_PAY_HEADER]: "1",
      },
    }),
    deps,
  );
  assert.equal(paid.status, 200);
  const paidBody = await paid.json();
  const status = await handleSellerPlanGrantStatus(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "GET",
      headers: { "x-vet402-seller-plan-proof": token },
    }),
    deps,
  );
  const body = await status.json();
  assert.equal(status.status, 200);
  assert.equal(body.active, true);
  assert.equal(body.period_end, undefined);
  assert.equal(body.tier, undefined);
  assert.equal(body.amountAtomic, undefined);
  assert.match(status.headers.get("cache-control") ?? "", /no-store/);
  assert.match(status.headers.get("vary") ?? "", /x-vet402-seller-plan-proof/i);
  void paidBody;
});

// 12/20 01eebe6a dropped EIP712Domain and pinned that here. MetaMask then signed an empty domain and the server
// refused the first real payment (signature_does_not_match_from, 12/22). The wallet must be told the domain fields.
test("signSellerPlanPayment typed data declares EIP712Domain with the four USDC domain fields", async () => {
  const quote = {
    tier: "99" as const,
    amountAtomic: SELLER_PLAN_TIER_99.amountAtomic,
    receivedAtomic: "500000000",
    receivedUsd: "500",
    windowEnd: "2026-12-16T00:00:00.000Z",
  };
  const quoteBody = await (await sellerPlanPaymentRequired(HOST, undefined, quote)).json();
  let typeKeys: string[] = [];
  const eth: EthProvider = {
    request: async (args) => {
      if (args.method === "eth_signTypedData_v4") {
        const parsed = JSON.parse((args.params as [string, string])[1]) as { types: Record<string, unknown> };
        typeKeys = Object.keys(parsed.types);
        return "0x" + "22".repeat(65);
      }
      throw new Error("unexpected");
    },
  };
  await signSellerPlanPayment(eth, payer.address, quoteBody, Math.floor(T0 / 1000));
  assert.deepEqual(typeKeys, ["EIP712Domain", "TransferWithAuthorization"]);
});

test("proven phase step 1 does not still ask to confirm in step 2", () => {
  const src = readFileSync("src/components/sellers/SellerPlanBrowserPay.tsx", "utf8");
  const step1 = src.slice(src.indexOf("<ol"), src.indexOf("</li>"));
  assert.match(step1, /phase === "proven"/);
  assert.match(step1, /Confirm it in step 2 before paying/);
});

test("browser already-paid refusal is not ok true", async () => {
  const deps = payDeps();
  await proveHost(deps);
  const quoteBody = await quoteHost(deps);
  const first = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: {
        "PAYMENT-SIGNATURE": await signedHeader(quoteBody, "81", SELLER_PLAN_TIER_99.amountAtomic, T0),
        [SELLER_PLAN_BROWSER_PAY_HEADER]: "1",
      },
    }),
    deps,
  );
  assert.equal(first.status, 200);
  const second = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: {
        "PAYMENT-SIGNATURE": await signedHeader(quoteBody, "82", SELLER_PLAN_TIER_99.amountAtomic, T0),
        [SELLER_PLAN_BROWSER_PAY_HEADER]: "1",
      },
    }),
    deps,
  );
  const body = await second.json();
  assert.equal(body.error, "seller_plan_already_paid");
  assert.equal(body.charged, false);
  assert.notEqual(body.ok, true);
});

test("host B does not inherit host A paid phase", async () => {
  const { sellerPlanBrowserPhaseFromHostState } = await import("@/lib/billing/seller-plan-browser");
  const hostA = sellerPlanBrowserPhaseFromHostState({
    storedProof: "aa".repeat(32),
    proofAccepted: true,
    active: true,
  });
  assert.equal(hostA, "paid");
  const hostB = sellerPlanBrowserPhaseFromHostState({
    storedProof: null,
    proofAccepted: false,
    active: false,
  });
  assert.equal(hostB, "idle");
  assert.notEqual(hostB, hostA);
  const reloadedIssued = sellerPlanBrowserPhaseFromHostState({
    storedProof: "bb".repeat(32),
    proofAccepted: false,
    active: false,
  });
  assert.equal(reloadedIssued, "issued");
  const reloadedProven = sellerPlanBrowserPhaseFromHostState({
    storedProof: "cc".repeat(32),
    proofAccepted: true,
    active: false,
  });
  assert.equal(reloadedProven, "proven");
  const src = readFileSync("src/components/sellers/SellerPlanBrowserPay.tsx", "utf8");
  assert.match(src, /sellerPlanBrowserPhaseFromHostState/);
  assert.match(src, /setPhase\("idle"\)|setPhase\(sellerPlanBrowserPhaseFromHostState/);
  assert.match(src, /sellerPlanBrowserPhaseAfterHostAsync/);
});

test("failed settlement does not record seller_plan_paid", async () => {
  const store = createMemorySellerPlanStore({ now: () => T0 });
  store.setReceipt("500000000", "2026-12-12T00:00:00.000Z");
  const chain = new FakeBaseChain(() => Math.floor(T0 / 1000));
  const base = facilitatorFor(chain, { mode: "failed", calls: [], request: 0 });
  const paidHosts: string[] = [];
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
    recordSellerPlanPaid: (host) => {
      paidHosts.push(host);
    },
  };
  await proveHost(deps);
  const quoteBody = await quoteHost(deps);
  const paid = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: {
        "PAYMENT-SIGNATURE": await signedHeader(quoteBody, "71", SELLER_PLAN_TIER_99.amountAtomic, T0),
        [SELLER_PLAN_BROWSER_PAY_HEADER]: "1",
      },
    }),
    deps,
  );
  const paidBody = await paid.json();
  assert.notEqual(paid.status, 200, JSON.stringify(paidBody));
  assert.equal(store.ledger.length, 0);
  assert.deepEqual(paidHosts, []);
});

test("successful settlement records seller_plan_paid once", async () => {
  const paidHosts: string[] = [];
  const deps = { ...payDeps(), recordSellerPlanPaid: (host: string) => paidHosts.push(host) };
  const store = deps.store as ReturnType<typeof createMemorySellerPlanStore>;
  await proveHost(deps);
  const quoteBody = await quoteHost(deps);
  const paid = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: {
        "PAYMENT-SIGNATURE": await signedHeader(quoteBody, "72", SELLER_PLAN_TIER_99.amountAtomic, T0),
        [SELLER_PLAN_BROWSER_PAY_HEADER]: "1",
      },
    }),
    deps,
  );
  assert.equal(paid.status, 200);
  assert.equal(store.ledger.length, 1);
  assert.deepEqual(paidHosts, [HOST]);
});

test("public site-events POST does not record seller_plan_paid", () => {
  const route = readFileSync("src/app/api/v1/site-events/route.ts", "utf8");
  assert.doesNotMatch(
    route,
    /event === "seller_plan_proof_issued" \|\| event === "seller_plan_proof_confirmed" \|\| event === "seller_plan_paid"/,
  );
  assert.match(route, /seller_plan_proof_issued/);
  assert.match(route, /seller_plan_proof_confirmed/);
});

test("pp8 low: settled 200 uses a completion message and unfinished settlement keeps the pending sentence", async () => {
  const { sellerPlanBrowserPayResultMessage } = await import("@/lib/billing/seller-plan-browser");
  const settled = sellerPlanBrowserPayResultMessage({
    ok: true,
    charged: true,
    period_end: "2027-01-11T00:00:00.000Z",
  });
  assert.match(settled, /active until 2027-01-11T00:00:00.000Z/);
  assert.doesNotMatch(settled, /when settlement finishes/);
  assert.doesNotMatch(settled, /\b(we|our|us)\b/i);
  assert.doesNotMatch(settled, /—/);
  assert.doesNotMatch(settled, /;/);
  const pending = sellerPlanBrowserPayResultMessage({ charged: true, error: "seller_plan_pending" });
  assert.equal(pending, "Payment received. The seller plan activates when settlement finishes on Base.");
  const src = readFileSync("src/components/sellers/SellerPlanBrowserPay.tsx", "utf8");
  assert.match(src, /sellerPlanBrowserPayResultMessage/);
  assert.doesNotMatch(
    src,
    /setMessage\("Payment received\. The seller plan activates when settlement finishes on Base."\)/,
  );
});

function flattenSql(node: unknown, text: string[], params: unknown[]): void {
  if (node == null) return;
  if (typeof node === "string" || node instanceof String) {
    const value = String(node);
    params.push(value);
    text.push(value);
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) flattenSql(item, text, params);
    return;
  }
  if (typeof node !== "object") return;
  const o = node as { value?: unknown; queryChunks?: unknown[]; encoder?: unknown };
  if ("encoder" in o && "value" in o) {
    params.push(o.value);
    text.push("?");
    return;
  }
  if (Array.isArray(o.queryChunks)) {
    flattenSql(o.queryChunks, text, params);
    return;
  }
  if (Array.isArray(o.value) && o.value.every((part) => typeof part === "string")) {
    text.push(o.value.join(""));
  }
}

function sqlOf(q: unknown): { text: string; params: unknown[] } {
  const text: string[] = [];
  const params: unknown[] = [];
  flattenSql(q, text, params);
  return { text: text.join("").replace(/\s+/g, " ").trim(), params };
}

test("pp8 low: public proof_confirmed is stored only after the host proof is confirmed", async () => {
  const siteEvents: unknown[][] = [];
  let proven = false;
  __setDbForTests({
    insert: () => ({ values: () => ({ onConflictDoUpdate: () => ({ returning: async () => [] }) }) }),
    execute: async (q: unknown) => {
      const sql = sqlOf(q);
      if (sql.text.includes("INSERT INTO site_events_daily")) {
        siteEvents.push(sql.params);
        return { rows: [], rowCount: 1 };
      }
      if (sql.text.includes("FROM seller_plan_proofs")) {
        return { rows: proven ? [{ n: 1 }] : [] };
      }
      if (sql.text.includes("FROM x402_endpoints") && sql.text.includes("LIMIT 1")) {
        return { rows: [{ listed: 1 }] };
      }
      return { rows: [], rowCount: 0 };
    },
  } as never);
  const pending: Promise<unknown>[] = [];
  setAfterResponseSchedulerForTest((fn) => {
    pending.push(Promise.resolve().then(fn));
  });
  const { POST } = await import("../src/app/api/v1/site-events/route");
  const send = async (event: string) => {
    const res = await POST(
      new Request("http://localhost/api/v1/site-events", {
        method: "POST",
        headers: {
          "user-agent": "Mozilla/5.0",
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: JSON.stringify({ e: event, p: "/sellers/plan", r: HOST }),
      }) as never,
    );
    await Promise.all(pending);
    pending.length = 0;
    return res;
  };

  assert.equal((await send("seller_plan_proof_issued")).status, 204);
  assert.equal(siteEvents.filter((params) => params.includes("seller_plan_proof_issued")).length, 1);

  assert.equal((await send("seller_plan_proof_confirmed")).status, 204);
  assert.equal(siteEvents.filter((params) => params.includes("seller_plan_proof_confirmed")).length, 0);

  proven = true;
  assert.equal((await send("seller_plan_proof_confirmed")).status, 204);
  assert.equal(siteEvents.filter((params) => params.includes("seller_plan_proof_confirmed")).length, 1);

  const eventsSrc = readFileSync("src/lib/site-events.ts", "utf8");
  const routeSrc = readFileSync("src/app/api/v1/site-events/route.ts", "utf8");
  assert.match(eventsSrc + routeSrc, /seller_plan_proof_issued/);
  assert.match(
    eventsSrc + routeSrc,
    /proof_issued[\s\S]{0,240}(challenge|issued before|before confirm|before the host)/i,
  );
});

test("manual POST instructions say an active grant still charges on a headerless extend", () => {
  const plan = readFileSync("src/app/sellers/plan/page.tsx", "utf8");
  assert.match(plan, /already has an active seller plan/);
  assert.match(plan, /charges again|charged again|charges a second time/);
  const html = renderToStaticMarkup(createElement(SellerPlanArticle, { initialHost: HOST }));
  assert.match(html, /already has an active seller plan/);
  const note = html.slice(html.indexOf("If this host already has an active seller plan"));
  const sentence = note.slice(0, note.indexOf("</li>"));
  assert.doesNotMatch(sentence, /\b(we|our|us)\b/i);
  assert.doesNotMatch(sentence, /—/);
  assert.doesNotMatch(sentence, /;/);
});

test("refused-nonce migration and store wire-up exist", () => {
  assert.equal(existsSync("scripts/sql/2026-12-20-seller-plan-refused-nonces.sql"), true);
  const sql = readFileSync("scripts/sql/2026-12-20-seller-plan-refused-nonces.sql", "utf8");
  assert.match(sql, /seller_plan_browser_refused_nonces/);
  const memory = readFileSync("src/lib/billing/seller-plan-memory.ts", "utf8");
  assert.match(memory, /rememberBrowserRefusedAuthorization/);
  const pg = readFileSync("src/lib/billing/seller-plan-pg.ts", "utf8");
  assert.match(pg, /seller_plan_browser_refused_nonces/);
  const core = readFileSync("src/lib/billing/seller-plan-core.ts", "utf8");
  assert.match(core, /seller_plan_signature_refused/);
  assert.match(core, /rememberBrowserRefusedAuthorization/);
});

test("forward SQL adds seller_plan_proofs.token_hash for databases that already applied 2026-12-12", () => {
  const sql = readFileSync("scripts/sql/2026-12-20-seller-plan-proof-token-hash.sql", "utf8");
  assert.match(sql, /ALTER TABLE seller_plan_proofs ADD COLUMN IF NOT EXISTS token_hash text/);
  const dated = readFileSync("scripts/sql/2026-12-12-seller-plan.sql", "utf8");
  assert.doesNotMatch(dated, /ALTER TABLE seller_plan_proofs ADD COLUMN IF NOT EXISTS token_hash/);
  const migrate = readFileSync("tests/helpers/seller-plan-pg-migrate.ts", "utf8");
  const first = migrate.indexOf("2026-12-12-seller-plan.sql");
  const second = migrate.indexOf("2026-12-20-seller-plan-proof-token-hash.sql");
  assert.ok(first >= 0 && second > first, "fresh seller-plan DBs apply 12-12 then 12-20 token_hash");
});

test("unproven host can confirm proof and then pay", async () => {
  const deps = payDeps();
  const store = deps.store as ReturnType<typeof createMemorySellerPlanStore>;
  const unpaid = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, { method: "POST" }),
    deps,
  );
  assert.equal(unpaid.status, 403);
  assert.equal((await unpaid.json()).error, "host_not_proven");
  await proveHost(deps);
  const quoteBody = await quoteHost(deps);
  const paid = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: {
        "PAYMENT-SIGNATURE": await signedHeader(quoteBody, "a9", SELLER_PLAN_TIER_99.amountAtomic, T0),
        [SELLER_PLAN_BROWSER_PAY_HEADER]: "1",
      },
    }),
    deps,
  );
  const paidBody = await paid.json();
  assert.equal(paid.status, 200, JSON.stringify(paidBody));
  assert.equal(store.ledger.length, 1);
});

test("async pay completion does not change phase after the host switches", async () => {
  const { sellerPlanBrowserPhaseAfterHostAsync } = await import("@/lib/billing/seller-plan-browser");
  const hostBPhase = sellerPlanBrowserPhaseAfterHostAsync("a.example", "b.example", "proven", "pay_settled");
  assert.equal(hostBPhase, "proven");
  const sameHost = sellerPlanBrowserPhaseAfterHostAsync("a.example", "a.example", "proven", "pay_settled");
  assert.equal(sameHost, "paid");
  const src = readFileSync("src/components/sellers/SellerPlanBrowserPay.tsx", "utf8");
  assert.match(src, /sellerPlanBrowserPhaseAfterHostAsync/);
  assert.match(src, /hostRef/);
  assert.match(src, /useLayoutEffect\(\(\) => \{\s*\n\s*hostRef\.current = host;/);
});

test("latestFulfilledGrant ignores an expired period_end", async () => {
  const deps = payDeps();
  const store = deps.store as ReturnType<typeof createMemorySellerPlanStore>;
  await proveHost(deps);
  const quoteBody = await quoteHost(deps);
  const paid = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: {
        "PAYMENT-SIGNATURE": await signedHeader(quoteBody, "d1", SELLER_PLAN_TIER_99.amountAtomic, T0),
      },
    }),
    deps,
  );
  const paidBody = await paid.json();
  const live = await store.latestFulfilledGrant(HOST, payer.address, new Date(T0).toISOString());
  assert.ok(live);
  const expired = await store.latestFulfilledGrant(
    HOST,
    payer.address,
    new Date(Date.parse(paidBody.period_end) + 1000).toISOString(),
  );
  assert.equal(expired, null);
});

const STATUS_UNKNOWN_MESSAGE =
  "vet402 could not confirm the seller plan status and did not take a payment, so wait a moment and try again.";

function matchingQuote402() {
  return {
    x402Version: 2 as const,
    accepts: [
      {
        scheme: "exact" as const,
        network: "eip155:8453",
        amount: SELLER_PLAN_TIER_99.amountAtomic,
        asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        payTo: SELLER_PLAN_PAY_TO,
        maxTimeoutSeconds: 120,
        extra: { name: "USD Coin", version: "2" },
      },
    ],
  };
}

async function payWithStatusFetch(fetchImpl: typeof fetch) {
  const { runSellerPlanBrowserPay } = await import("@/lib/billing/seller-plan-browser");
  let signCalls = 0;
  const fetchCalls: string[] = [];
  const result = await runSellerPlanBrowserPay({
    host: HOST,
    account: payer.address,
    phase: "proven",
    displayAtomic: SELLER_PLAN_TIER_99.amountAtomic,
    proofToken: "ab".repeat(32),
    eth: {
      request: async () => {
        throw new Error("wallet must not be asked to sign");
      },
    },
    fetchImpl: async (url, init) => {
      fetchCalls.push(`${init?.method ?? "GET"} ${String(url)}`);
      return fetchImpl(url, init);
    },
    signPayment: async () => {
      signCalls += 1;
      return { header: "should-not-sign", amountAtomic: SELLER_PLAN_TIER_99.amountAtomic };
    },
  });
  return { result, signCalls, fetchCalls };
}

test("status GET 503 does not quote or call signPayment", async () => {
  const { result, signCalls, fetchCalls } = await payWithStatusFetch(async (_url, init) => {
    if ((init?.method ?? "GET") === "GET") {
      return Response.json({ error: "seller_plan_not_ready" }, { status: 503 });
    }
    return Response.json(matchingQuote402(), { status: 402 });
  });
  assert.equal(signCalls, 0);
  assert.equal(fetchCalls.some((c) => c.startsWith("POST ")), false);
  assert.equal(result.kind, "error");
  if (result.kind === "error") assert.equal(result.message, STATUS_UNKNOWN_MESSAGE);
});

test("status GET throw does not quote or call signPayment", async () => {
  const { result, signCalls, fetchCalls } = await payWithStatusFetch(async (_url, init) => {
    if ((init?.method ?? "GET") === "GET") {
      throw new Error("network down");
    }
    return Response.json(matchingQuote402(), { status: 402 });
  });
  assert.equal(signCalls, 0);
  assert.equal(fetchCalls.some((c) => c.startsWith("POST ")), false);
  assert.equal(result.kind, "error");
  if (result.kind === "error") assert.equal(result.message, STATUS_UNKNOWN_MESSAGE);
});

test("status GET 200 without active does not quote or call signPayment", async () => {
  const { result, signCalls, fetchCalls } = await payWithStatusFetch(async (_url, init) => {
    if ((init?.method ?? "GET") === "GET") {
      return Response.json({ host: HOST, amountAtomic: SELLER_PLAN_TIER_99.amountAtomic });
    }
    return Response.json(matchingQuote402(), { status: 402 });
  });
  assert.equal(signCalls, 0);
  assert.equal(fetchCalls.some((c) => c.startsWith("POST ")), false);
  assert.equal(result.kind, "error");
  if (result.kind === "error") assert.equal(result.message, STATUS_UNKNOWN_MESSAGE);
});

test("status GET 200 active false still asks for a quote", async () => {
  const { runSellerPlanBrowserPay } = await import("@/lib/billing/seller-plan-browser");
  let signCalls = 0;
  const fetchCalls: string[] = [];
  const result = await runSellerPlanBrowserPay({
    host: HOST,
    account: payer.address,
    phase: "proven",
    displayAtomic: SELLER_PLAN_TIER_99.amountAtomic,
    proofToken: "ab".repeat(32),
    eth: {
      request: async () => {
        throw new Error("wallet signs in this path");
      },
    },
    fetchImpl: async (url, init) => {
      fetchCalls.push(`${init?.method ?? "GET"} ${String(url)}`);
      if ((init?.method ?? "GET") === "GET") {
        return Response.json({ host: HOST, active: false });
      }
      if (!init?.headers || !(init.headers instanceof Headers) || !init.headers.get("PAYMENT-SIGNATURE")) {
        return Response.json(matchingQuote402(), { status: 402 });
      }
      return Response.json({ ok: true, charged: true, period_end: "2027-01-19T00:00:00.000Z" });
    },
    signPayment: async () => {
      signCalls += 1;
      return { header: "signed", amountAtomic: SELLER_PLAN_TIER_99.amountAtomic };
    },
  });
  assert.equal(signCalls, 1);
  assert.equal(fetchCalls.some((c) => c.startsWith("POST ")), true);
  assert.equal(result.kind, "settled");
});

test("pp11: 503 unknown pay keeps header for resend without a second wallet sign", async () => {
  const heldHeader = "same-payment-header-value";
  let signCalls = 0;
  let payPosts = 0;
  const { runSellerPlanBrowserPay, runSellerPlanBrowserResendPayment } = await import("@/lib/billing/seller-plan-browser");
  const first = await runSellerPlanBrowserPay({
    host: HOST,
    account: payer.address,
    phase: "proven",
    displayAtomic: SELLER_PLAN_TIER_99.amountAtomic,
    proofToken: "ab".repeat(32),
    eth: { request: async () => "0x" + "11".repeat(65) },
    fetchImpl: async (_url, init) => {
      if ((init?.method ?? "GET") === "GET") {
        return Response.json({ host: HOST, active: false });
      }
      if (!init?.headers || !(init.headers instanceof Headers) || !init.headers.get("PAYMENT-SIGNATURE")) {
        return Response.json(matchingQuote402(), { status: 402 });
      }
      payPosts += 1;
      if (payPosts === 1) {
        return Response.json({ charged: "unknown", error: "seller_plan_pending" }, { status: 503 });
      }
      return Response.json({ ok: true, charged: true, period_end: "2027-01-19T00:00:00.000Z" });
    },
    signPayment: async () => {
      signCalls += 1;
      return { header: heldHeader, amountAtomic: SELLER_PLAN_TIER_99.amountAtomic };
    },
  });
  assert.equal(signCalls, 1);
  assert.equal(first.kind, "hold");
  if (first.kind === "hold") assert.equal(first.paymentHeader, heldHeader);
  const second = await runSellerPlanBrowserResendPayment({ host: HOST, paymentHeader: heldHeader, fetchImpl: async (_url, init) => {
    assert.ok(init?.headers instanceof Headers);
    assert.equal(init.headers.get("PAYMENT-SIGNATURE"), heldHeader);
    payPosts += 1;
    return Response.json({ ok: true, charged: true, period_end: "2027-01-19T00:00:00.000Z" });
  } });
  assert.equal(signCalls, 1);
  assert.equal(second.kind, "settled");
  const src = readFileSync("src/components/sellers/SellerPlanBrowserPay.tsx", "utf8");
  assert.match(src, /Resend same payment/);
  assert.match(src, /runSellerPlanBrowserResendPayment/);
});

test("unknown grant status disables the sign button and shows the wait message", async () => {
  const { SELLER_PLAN_STATUS_UNKNOWN_MESSAGE } = await import("@/lib/billing/seller-plan-browser");
  assert.equal(SELLER_PLAN_STATUS_UNKNOWN_MESSAGE, STATUS_UNKNOWN_MESSAGE);
  const src = readFileSync("src/components/sellers/SellerPlanBrowserPay.tsx", "utf8");
  assert.match(src, /SELLER_PLAN_STATUS_UNKNOWN_MESSAGE/);
  assert.match(src, /statusUnknown/);
  assert.match(src, /disabled=\{busy \|\| !account \|\| !quotedAtomic \|\| statusUnknown \|\| signatureHeld \|\| proofReissueRequired\}/);
  assert.match(src, /sellerPlanBrowserPayHoldsSignature/);
});

function sellerPlanSqlText(q: unknown): string {
  return sqlOf(q).text;
}

function dbWithSellerPlanSchema(opts: { proofTokenHash: boolean; browserRefusedNonces?: boolean }) {
  const browserRefused = opts.browserRefusedNonces !== false;
  return {
    insert: () => ({
      values: () => ({
        onConflictDoUpdate: () => ({
          returning: async () => [{ bucketKey: "seller-plan", count: 1, resetAt: new Date(Date.now() + 60_000) }],
        }),
      }),
    }),
    execute: async (q: unknown) => {
      const text = sellerPlanSqlText(q);
      if (text.includes("AS ready") || text.includes("as ready")) {
        if (text.includes("seller_plan_browser_refused_nonces")) {
          return { rows: [{ ready: browserRefused }] };
        }
        const asksProofTokenHash =
          text.includes("table_name = 'seller_plan_proofs'") && text.includes("column_name = 'token_hash'");
        if (asksProofTokenHash && !opts.proofTokenHash) return { rows: [{ ready: false }] };
        return { rows: [{ ready: true }] };
      }
      if (text.includes("FROM seller_plan_proofs") && text.includes("token_hash")) {
        if (!opts.proofTokenHash) {
          const err = Object.assign(new Error("column seller_plan_proofs.token_hash does not exist"), { code: "42703" });
          throw err;
        }
        return { rows: [{ n: 1 }] };
      }
      if (text.includes("FROM seller_plan_proofs")) {
        return { rows: [{ n: 1 }] };
      }
      // The host receipt read also names x402_endpoints (2026-12-22: it starts from the host's listings), so it is matched first.
      if (text.includes("received_atomic")) {
        return { rows: [{ received_atomic: "500000000", window_end: "2026-12-12T00:00:00.000Z" }] };
      }
      if (text.includes("FROM x402_endpoints")) {
        return { rows: [{ n: 1 }] };
      }
      if (text.includes("FROM seller_plan_grants")) {
        return { rows: [] };
      }
      return { rows: [], rowCount: 0 };
    },
  };
}

test("2026-12-12 columns without proofs.token_hash do not 503 the existing seller-plan POST", async () => {
  resetSellerPlanSchemaReadyForTest();
  __setDbForTests(dbWithSellerPlanSchema({ proofTokenHash: false }) as never);
  const res = await handleSellerPlanHttp(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, { method: "POST" }),
  );
  const body = await res.json();
  assert.notEqual(res.status, 503, JSON.stringify(body));
  assert.equal(res.status, 402, JSON.stringify(body));
});

test("missing proofs.token_hash returns 503 with a reason on proof-token paths only", async () => {
  resetSellerPlanSchemaReadyForTest();
  __setDbForTests(dbWithSellerPlanSchema({ proofTokenHash: false }) as never);
  const proofGet = await handleSellerPlanGrantStatusHttp(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "GET",
      headers: { "x-vet402-seller-plan-proof": "ab".repeat(32) },
    }),
  );
  const proofGetBody = await proofGet.json();
  assert.equal(proofGet.status, 503, JSON.stringify(proofGetBody));
  assert.equal(typeof proofGetBody.reason, "string");
  assert.match(String(proofGetBody.reason), /token_hash/);

  const confirm = await handleSellerPlanProofConfirmHttp(
    new NextRequest("https://vet402.com/api/v1/billing/seller-plan/proof/confirm", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ host: HOST }),
    }),
  );
  const confirmBody = await confirm.json();
  assert.equal(confirm.status, 503, JSON.stringify(confirmBody));
  assert.equal(typeof confirmBody.reason, "string");
  assert.match(String(confirmBody.reason), /token_hash/);

  const post = await handleSellerPlanHttp(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, { method: "POST" }),
  );
  assert.notEqual(post.status, 503);
});

test("pp10 low: missing proofs.token_hash 503 does not name the migration file path", async () => {
  resetSellerPlanSchemaReadyForTest();
  __setDbForTests(dbWithSellerPlanSchema({ proofTokenHash: false }) as never);
  const proofGet = await handleSellerPlanGrantStatusHttp(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "GET",
      headers: { "x-vet402-seller-plan-proof": "ab".repeat(32) },
    }),
  );
  const proofGetBody = await proofGet.json();
  const proofGetText = JSON.stringify(proofGetBody);
  assert.equal(proofGet.status, 503, proofGetText);
  assert.equal(proofGetBody.error, "seller_plan_not_ready");
  assert.equal(proofGetBody.reason, "seller_plan_proof_token_hash_not_ready");
  assert.doesNotMatch(proofGetText, /scripts\/sql\//);
  assert.doesNotMatch(proofGetText, /2026-12-20-seller-plan-proof-token-hash\.sql/);

  const confirm = await handleSellerPlanProofConfirmHttp(
    new NextRequest("https://vet402.com/api/v1/billing/seller-plan/proof/confirm", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ host: HOST }),
    }),
  );
  const confirmBody = await confirm.json();
  const confirmText = JSON.stringify(confirmBody);
  assert.equal(confirm.status, 503, confirmText);
  assert.equal(confirmBody.error, "seller_plan_not_ready");
  assert.equal(confirmBody.reason, "seller_plan_proof_token_hash_not_ready");
  assert.doesNotMatch(confirmText, /scripts\/sql\//);
  assert.doesNotMatch(confirmText, /2026-12-20-seller-plan-proof-token-hash\.sql/);
});

test("public buySellerPlan docs name proof readiness reason codes, not SQL paths", () => {
  const sliceJson = (text: string) => {
    const start = text.indexOf('"/api/v1/billing/seller-plan"');
    const end = text.indexOf('"/api/v1/billing/seller-plan/proof"', start);
    return text.slice(start, end);
  };
  const sliceYaml = (text: string) => {
    const start = text.indexOf("\n  /api/v1/billing/seller-plan:");
    const end = text.indexOf("\n  /api/v1/billing/seller-plan/proof:", start);
    return text.slice(start, end);
  };
  for (const [file, slice] of [
    ["data/listings/openapi.json", sliceJson(readFileSync("data/listings/openapi.json", "utf8"))],
    ["docs/openapi.yaml", sliceYaml(readFileSync("docs/openapi.yaml", "utf8"))],
  ] as const) {
    assert.match(slice, /seller_plan_proof_token_hash_not_ready/, file);
    assert.match(slice, /seller_plan_proof_reissue_required/, file);
    assert.doesNotMatch(slice, /2026-12-20-seller-plan-proof-token-hash\.sql/, file);
  }
});

test("pp12 deploy-order: code before refused-nonce SQL keeps headerless seller-plan POST on 402 not 503", async () => {
  resetSellerPlanSchemaReadyForTest();
  __setDbForTests(dbWithSellerPlanSchema({ proofTokenHash: true, browserRefusedNonces: false }) as never);
  const res = await handleSellerPlanHttp(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, { method: "POST" }),
  );
  const body = await res.json();
  assert.equal(res.status, 402, JSON.stringify(body));
  assert.doesNotMatch(JSON.stringify(body), /scripts\/sql\//);
});

test("pp12 high: browser pay POST without refused-nonce table is 503 without naming SQL paths", async () => {
  resetSellerPlanSchemaReadyForTest();
  __setDbForTests(dbWithSellerPlanSchema({ proofTokenHash: true, browserRefusedNonces: false }) as never);
  const res = await handleSellerPlanHttp(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: { "PAYMENT-SIGNATURE": "opaque", [SELLER_PLAN_BROWSER_PAY_HEADER]: "1" },
    }),
  );
  const body = await res.json();
  assert.equal(res.status, 503, JSON.stringify(body));
  assert.equal(body.error, "seller_plan_not_ready");
  assert.doesNotMatch(JSON.stringify(body), /scripts\/sql\//);
});

test("pp12 high: without refused-nonce table headerless POST can still settle a signature the browser path would have refused", async () => {
  const deps = payDeps();
  const store = deps.store as ReturnType<typeof createMemorySellerPlanStore>;
  const originalRemember = store.rememberBrowserRefusedAuthorization.bind(store);
  const originalRefused = store.isBrowserRefusedAuthorization.bind(store);
  store.rememberBrowserRefusedAuthorization = async () => {
    throw Object.assign(new Error('relation "seller_plan_browser_refused_nonces" does not exist'), { code: "42P01" });
  };
  store.isBrowserRefusedAuthorization = async () => false;
  await proveHost(deps);
  const quoteBody = await quoteHost(deps);
  await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: {
        "PAYMENT-SIGNATURE": await signedHeader(quoteBody, "c0", SELLER_PLAN_TIER_99.amountAtomic, T0),
        [SELLER_PLAN_BROWSER_PAY_HEADER]: "1",
      },
    }),
    deps,
  );
  assert.equal(store.ledger.length, 1);
  const dupHeader = await signedHeader(quoteBody, "c1", SELLER_PLAN_TIER_99.amountAtomic, T0);
  const browserDup = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: { "PAYMENT-SIGNATURE": dupHeader, [SELLER_PLAN_BROWSER_PAY_HEADER]: "1" },
    }),
    deps,
  );
  assert.equal(browserDup.status, 503);
  assert.equal(store.ledger.length, 1);
  const headerless = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: { "PAYMENT-SIGNATURE": dupHeader },
    }),
    deps,
  );
  assert.equal(headerless.status, 200, JSON.stringify(await headerless.clone().json()));
  assert.equal(store.ledger.length, 2);
  store.rememberBrowserRefusedAuthorization = originalRemember;
  store.isBrowserRefusedAuthorization = originalRefused;
});

test("pp12 low1: failed refused-nonce remember returns 503 without already_paid and leaves the nonce unsettled", async () => {
  const deps = payDeps();
  const store = deps.store as ReturnType<typeof createMemorySellerPlanStore>;
  store.rememberBrowserRefusedAuthorization = async () => {
    throw Object.assign(new Error('relation "seller_plan_browser_refused_nonces" does not exist'), { code: "42P01" });
  };
  await proveHost(deps);
  const quoteBody = await quoteHost(deps);
  await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: {
        "PAYMENT-SIGNATURE": await signedHeader(quoteBody, "d0", SELLER_PLAN_TIER_99.amountAtomic, T0),
        [SELLER_PLAN_BROWSER_PAY_HEADER]: "1",
      },
    }),
    deps,
  );
  assert.equal(store.ledger.length, 1);
  const dupHeader = await signedHeader(quoteBody, "d1", SELLER_PLAN_TIER_99.amountAtomic, T0);
  const dup = await handleSellerPlan(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "POST",
      headers: { "PAYMENT-SIGNATURE": dupHeader, [SELLER_PLAN_BROWSER_PAY_HEADER]: "1" },
    }),
    deps,
  );
  const dupBody = await dup.json();
  assert.equal(dup.status, 503, JSON.stringify(dupBody));
  assert.notEqual(dupBody.error, "seller_plan_already_paid");
  assert.equal(store.ledger.length, 1);
});

test("pp12 medium2: resend with ok true charged false and future period_end shows active not payment_failed", async () => {
  const { runSellerPlanBrowserResendPayment } = await import("@/lib/billing/seller-plan-browser");
  const future = new Date(Date.now() + 86_400_000).toISOString();
  const result = await runSellerPlanBrowserResendPayment({
    host: HOST,
    paymentHeader: "held-signature",
    fetchImpl: async () =>
      Response.json({ ok: true, charged: false, period_end: future, extended: false }),
  });
  assert.equal(result.kind, "active");
  if (result.kind === "active") {
    assert.equal(result.periodEnd, future);
    assert.match(result.message, /active until/);
  }
});

test("pp12 medium1: pay POST connection failure keeps signature for resend without a second wallet sign", async () => {
  const heldHeader = "network-drop-header";
  let signCalls = 0;
  const { runSellerPlanBrowserPay } = await import("@/lib/billing/seller-plan-browser");
  const result = await runSellerPlanBrowserPay({
    host: HOST,
    account: payer.address,
    phase: "proven",
    displayAtomic: SELLER_PLAN_TIER_99.amountAtomic,
    proofToken: "ab".repeat(32),
    eth: { request: async () => "0x" + "22".repeat(65) },
    fetchImpl: async (_url, init) => {
      if ((init?.method ?? "GET") === "GET") {
        return Response.json({ host: HOST, active: false });
      }
      if (!init?.headers || !(init.headers instanceof Headers) || !init.headers.get("PAYMENT-SIGNATURE")) {
        return Response.json(matchingQuote402(), { status: 402 });
      }
      throw new TypeError("fetch failed");
    },
    signPayment: async () => {
      signCalls += 1;
      return { header: heldHeader, amountAtomic: SELLER_PLAN_TIER_99.amountAtomic };
    },
  });
  assert.equal(signCalls, 1);
  assert.equal(result.kind, "hold");
  if (result.kind === "hold") assert.equal(result.paymentHeader, heldHeader);
});

test("pp12 low2: charged true without period_end keeps the settlement pending sentence", async () => {
  const { sellerPlanBrowserPayResultMessage } = await import("@/lib/billing/seller-plan-browser");
  const pending = sellerPlanBrowserPayResultMessage({ ok: true, charged: true });
  assert.equal(pending, "Payment received. The seller plan activates when settlement finishes on Base.");
});

test("pp13: empty 504 pay POST holds the same signature for resend", async () => {
  const heldHeader = "pp13-empty-504-header";
  let signCalls = 0;
  const { runSellerPlanBrowserPay } = await import("@/lib/billing/seller-plan-browser");
  const result = await runSellerPlanBrowserPay({
    host: HOST,
    account: payer.address,
    phase: "proven",
    displayAtomic: SELLER_PLAN_TIER_99.amountAtomic,
    proofToken: "ab".repeat(32),
    eth: { request: async () => "0x" + "33".repeat(65) },
    fetchImpl: async (_url, init) => {
      if ((init?.method ?? "GET") === "GET") {
        return Response.json({ host: HOST, active: false });
      }
      if (!init?.headers || !(init.headers instanceof Headers) || !init.headers.get("PAYMENT-SIGNATURE")) {
        return Response.json(matchingQuote402(), { status: 402 });
      }
      return new Response("", { status: 504 });
    },
    signPayment: async () => {
      signCalls += 1;
      return { header: heldHeader, amountAtomic: SELLER_PLAN_TIER_99.amountAtomic };
    },
  });
  assert.equal(signCalls, 1);
  assert.equal(result.kind, "hold");
  if (result.kind === "hold") assert.equal(result.paymentHeader, heldHeader);
});

test("pp15 high: inconclusive HTTP 200 holds the signature and does not allow another sign", async () => {
  const { sellerPlanBrowserPayFromHttpPost, sellerPlanBrowserPayHoldsSignature } = await import(
    "@/lib/billing/seller-plan-browser"
  );
  const header = "pp15-pending-n1";
  const result = sellerPlanBrowserPayFromHttpPost(
    200,
    { error: "seller_plan_pending", charged: "unknown" },
    header,
  );
  assert.equal(sellerPlanBrowserPayHoldsSignature(result), true);
  if (result.kind === "hold") {
    assert.equal(result.paymentHeader, header);
    assert.notEqual(result.charged, false);
  }
});

test("pp15: fetch throw after sign uses unknown status message without charged true", async () => {
  const { runSellerPlanBrowserPay, SELLER_PLAN_PAY_STATUS_UNKNOWN_MESSAGE } = await import(
    "@/lib/billing/seller-plan-browser"
  );
  const result = await runSellerPlanBrowserPay({
    host: HOST,
    account: payer.address,
    phase: "proven",
    displayAtomic: SELLER_PLAN_TIER_99.amountAtomic,
    proofToken: "ab".repeat(32),
    eth: { request: async () => "0x" + "cc".repeat(65) },
    fetchImpl: async (_url, init) => {
      if ((init?.method ?? "GET") === "GET") {
        return Response.json({ host: HOST, active: false });
      }
      if (!init?.headers || !(init.headers instanceof Headers) || !init.headers.get("PAYMENT-SIGNATURE")) {
        return Response.json(matchingQuote402(), { status: 402 });
      }
      throw new Error("network down");
    },
    signPayment: async () => ({ header: "signed-after-network-down", amountAtomic: SELLER_PLAN_TIER_99.amountAtomic }),
  });
  assert.equal(result.kind, "hold");
  if (result.kind === "hold") {
    assert.equal(result.charged, "unknown");
    assert.equal(result.message, SELLER_PLAN_PAY_STATUS_UNKNOWN_MESSAGE);
    assert.equal(result.paymentHeader, "signed-after-network-down");
  }
});

test("pp15: parallel browser nonces: second is payment_open, facilitator verify once, refused ledger", async () => {
  const store = createMemorySellerPlanStore({ now: () => T0 });
  store.setReceipt("500000000", "2026-12-12T00:00:00.000Z");
  const chain = new FakeBaseChain(() => Math.floor(T0 / 1000));
  const settles: { key: string; request: number }[] = [];
  let verifies = 0;
  const base = facilitatorFor(chain, { mode: "slow_settled", calls: settles, request: 0, slowMs: 200 });
  const verify = base.verifyPayment!;
  const deps: SellerPlanDeps = {
    store,
    nowMs: () => T0,
    verifyPayment: async (...args) => {
      verifies += 1;
      await new Promise((r) => setTimeout(r, 50));
      return verify(...args);
    },
    settlePayment: base.settlePayment,
    cdpConfigured: () => true,
    isOwnWallet: async () => false,
    resolver: null,
    fetchImpl: async () => new Response("nope", { status: 404 }),
    rateLimit: allowAll,
  };
  await proveHost(deps);
  const quoteBody = await quoteHost(deps);
  const signHeader = async (byte: string) =>
    signedHeader(quoteBody, byte, SELLER_PLAN_TIER_99.amountAtomic, T0);
  const postPay = (header: string) =>
    handleSellerPlan(
      new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
        method: "POST",
        headers: { "PAYMENT-SIGNATURE": header, [SELLER_PLAN_BROWSER_PAY_HEADER]: "1" },
      }),
      deps,
    );
  const hA = await signHeader("e1");
  const hB = await signHeader("e2");
  const keyB = { network: "eip155:8453", payer: payer.address.toLowerCase(), nonce: `0x${"e2".repeat(32)}` };
  const [ra, rb] = await Promise.all([postPay(hA), postPay(hB)]);
  assert.deepEqual([ra.status, rb.status].sort(), [200, 409]);
  const refused = ra.status === 409 ? ra : rb;
  const refusedBody = await refused.json();
  assert.equal(refusedBody.error, "seller_plan_payment_open");
  assert.equal(refusedBody.charged, false);
  assert.equal(verifies, 1);
  assert.equal(settles.length, 1);
  assert.ok(await store.isBrowserRefusedAuthorization(keyB));
});

test("pp13: charged false with unknown error on 502 holds the signature", async () => {
  const {
    sellerPlanBrowserPayFromHttpPost,
    sellerPlanPayResponseDefiniteRefusal,
    sellerPlanPayResponseMayHaveCharged,
  } = await import("@/lib/billing/seller-plan-browser");
  const header = "pp13-unknown-error";
  const body = { charged: false as const, error: "proxy_gateway_timeout" };
  assert.equal(sellerPlanPayResponseMayHaveCharged(body), false);
  assert.equal(sellerPlanPayResponseDefiniteRefusal(body), false);
  const result = sellerPlanBrowserPayFromHttpPost(502, body, header);
  assert.equal(result.kind, "hold");
  if (result.kind === "hold") assert.equal(result.paymentHeader, header);
});

test("pp13: definite refusal charged false stays error so a new signature is allowed", async () => {
  const { sellerPlanBrowserPayFromHttpPost } = await import("@/lib/billing/seller-plan-browser");
  for (const error of ["seller_plan_signature_refused", "host_not_proven"] as const) {
    const result = sellerPlanBrowserPayFromHttpPost(409, { charged: false, error }, "hdr");
    assert.equal(result.kind, "error", error);
    if (result.kind === "error") {
      assert.match(result.message, /^No payment was taken\./, error);
      assert.doesNotMatch(result.message, new RegExp(`^${error}$`), error);
    }
  }
  const open = sellerPlanBrowserPayFromHttpPost(409, { charged: false, error: "seller_plan_payment_open" }, "hdr");
  assert.equal(open.kind, "error");
  if (open.kind === "error") {
    assert.match(open.message, /^This signature was not charged\./);
  }
});

test("buyer check 1222: a 402 insufficient_funds with charged false is a refusal that says the balance is short", async () => {
  const { sellerPlanBrowserPayFromHttpPost, SELLER_PLAN_PAY_STATUS_UNKNOWN_MESSAGE } = await import("@/lib/billing/seller-plan-browser");
  for (const error of ["insufficient_funds", "invalid_exact_evm_insufficient_balance"]) {
    const result = sellerPlanBrowserPayFromHttpPost(402, { charged: false, error }, "hdr");
    assert.equal(result.kind, "error", error);
    if (result.kind === "error") {
      assert.notEqual(result.message, SELLER_PLAN_PAY_STATUS_UNKNOWN_MESSAGE);
      assert.match(result.message, /^No payment was taken\. The wallet does not hold enough USDC on Base/);
    }
  }
  // Without charged false the same code still holds the signature: money may have moved.
  const unclear = sellerPlanBrowserPayFromHttpPost(402, { error: "insufficient_funds" }, "hdr");
  assert.equal(unclear.kind, "hold");
});

test("a payment still being checked is not called finished on the page", async () => {
  const { sellerPlanBrowserPayFromHttpPost } = await import("@/lib/billing/seller-plan-browser");
  const result = sellerPlanBrowserPayFromHttpPost(
    409,
    { charged: false, error: "seller_plan_payment_open", earlier_payment: "checking", retry_at: "2026-12-22T10:05:00.000Z" },
    "hdr",
  );
  assert.equal(result.kind, "error");
  if (result.kind === "error") {
    assert.equal(
      result.message,
      "This signature was not charged. An earlier payment for this host is still being checked. If it is yours, send that same PAYMENT-SIGNATURE again to read its result. Otherwise sign a new authorization after 2026-12-22 10:05:00 UTC. This signature will not be charged.",
    );
  }
});

test("buyer check 1222: seller_plan_payment_open names the wait and the time to sign again", async () => {
  const { sellerPlanBrowserPayFromHttpPost } = await import("@/lib/billing/seller-plan-browser");
  const result = sellerPlanBrowserPayFromHttpPost(
    409,
    { charged: false, error: "seller_plan_payment_open", retry_at: "2026-12-22T10:05:00.000Z" },
    "hdr",
  );
  assert.equal(result.kind, "error");
  if (result.kind === "error") {
    assert.equal(
      result.message,
      "This signature was not charged. An earlier payment for this host is not finished yet. If it is yours, send that same PAYMENT-SIGNATURE again to read its result. Otherwise sign a new authorization after 2026-12-22 10:05:00 UTC. This signature will not be charged.",
    );
  }
});

test("buyer check 1222: quote errors are words, with the code kept in brackets when unknown", async () => {
  const { sellerPlanQuoteErrorMessage, SELLER_PLAN_HOST_NOT_PROVEN_MESSAGE } = await import("@/lib/billing/seller-plan-browser");
  assert.equal(sellerPlanQuoteErrorMessage("host_not_proven"), SELLER_PLAN_HOST_NOT_PROVEN_MESSAGE);
  assert.match(sellerPlanQuoteErrorMessage("weird_code"), /\(weird_code\)/);
  assert.match(sellerPlanQuoteErrorMessage(undefined), /\(quote_failed\)/);
});

test("pp13 property: inconclusive pay POST never allows Sign payment until hold clears", async () => {
  const {
    SELLER_PLAN_DEFINITE_PAY_REFUSAL_ERRORS,
    sellerPlanBrowserPayFromHttpPost,
    sellerPlanBrowserPayHoldsSignature,
    sellerPlanPayResponseDefiniteRefusal,
  } = await import("@/lib/billing/seller-plan-browser");
  const paySrc = readFileSync("src/components/sellers/SellerPlanBrowserPay.tsx", "utf8");
  assert.match(paySrc, /Sign payment on Base/);
  assert.match(paySrc, /classifySellerPlanBrowserPayPost|sellerPlanBrowserPayHoldsSignature/);
  const browserSrc = readFileSync("src/lib/billing/seller-plan-browser.ts", "utf8");
  assert.match(browserSrc, /export function classifySellerPlanBrowserPayPost/);
  const statuses = [200, 400, 402, 403, 404, 409, 429, 500, 502, 503, 504];
  const bodies: import("@/lib/billing/seller-plan-browser").SellerPlanPayPostBody[] = [
    {},
    { charged: true },
    { charged: "unknown" },
    { charged: "unknown", error: "seller_plan_pending" },
    { charged: false },
    { charged: false, error: "seller_plan_not_ready" },
    { charged: false, error: "not_in_whitelist" },
    ...[...SELLER_PLAN_DEFINITE_PAY_REFUSAL_ERRORS].map((error) => ({ charged: false as const, error })),
  ];
  const header = "property-header";
  for (const status of statuses) {
    for (const body of bodies) {
      const result = sellerPlanBrowserPayFromHttpPost(status, body, header);
      const definite = sellerPlanPayResponseDefiniteRefusal(body);
      if (result.kind === "settled" || result.kind === "active") {
        assert.equal(sellerPlanBrowserPayHoldsSignature(result), false, `status ${status} body ${JSON.stringify(body)}`);
      } else if (definite) {
        assert.equal(result.kind, "error", `status ${status} body ${JSON.stringify(body)}`);
      } else {
        assert.equal(
          sellerPlanBrowserPayHoldsSignature(result),
          true,
          `status ${status} body ${JSON.stringify(body)}`,
        );
        if (result.kind === "hold") assert.equal(result.paymentHeader, header);
      }
      const signatureHeld = sellerPlanBrowserPayHoldsSignature(result);
      const allowsSignButton =
        mayRequestPaymentSignature("proven") && !signatureHeld && !definite && result.kind !== "settled" && result.kind !== "active";
      if (signatureHeld) {
        assert.equal(allowsSignButton, false, `status ${status} body ${JSON.stringify(body)}`);
      }
    }
  }
});

test("pp11: legacy proven host without token_hash returns reissue guidance", async () => {
  const deps = payDeps();
  const store = deps.store as ReturnType<typeof createMemorySellerPlanStore>;
  store.proveWithoutTokenHash(HOST);
  const token = "ab".repeat(32);
  const { handleSellerPlanGrantStatus } = await import("@/lib/billing/seller-plan-core");
  const res = await handleSellerPlanGrantStatus(
    new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
      method: "GET",
      headers: { "x-vet402-seller-plan-proof": token },
    }),
    deps,
  );
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.error, "seller_plan_proof_reissue_required");
  const paySrc = readFileSync("src/components/sellers/SellerPlanBrowserPay.tsx", "utf8");
  assert.match(paySrc, /proofReissueRequired/);
  assert.match(paySrc, /Issue a new proof token in step 1/);
});

async function runVtPlanpay1220MemoryRace(verifyingWritable: boolean) {
  const store = createMemorySellerPlanStore({ now: () => T0, verifyingWritable });
  store.setReceipt("500000000", "2026-12-12T00:00:00.000Z");
  const chain = new FakeBaseChain(() => Math.floor(T0 / 1000));
  const settles: { key: string; request: number }[] = [];
  const base = facilitatorFor(chain, { mode: "slow_settled", calls: settles, request: 0, slowMs: 300 });
  const B_NONCE = `0x${"f2".repeat(32)}`.toLowerCase();
  const insertBrowser = store.insertReceivedBrowser.bind(store);
  store.insertReceivedBrowser = async (row, payer, nowIso) => {
    if (row.nonce.toLowerCase() === B_NONCE) await new Promise((r) => setTimeout(r, 500));
    return insertBrowser(row, payer, nowIso);
  };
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
  const quoteBody = await quoteHost(deps);
  const postPay = (header: string) =>
    handleSellerPlan(
      new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${encodeURIComponent(HOST)}`, {
        method: "POST",
        headers: { "PAYMENT-SIGNATURE": header, [SELLER_PLAN_BROWSER_PAY_HEADER]: "1" },
      }),
      deps,
    );
  const hA = await signedHeader(quoteBody, "f1", SELLER_PLAN_TIER_99.amountAtomic, T0);
  const hB = await signedHeader(quoteBody, "f2", SELLER_PLAN_TIER_99.amountAtomic, T0);
  const keyB = { network: "eip155:8453", payer: payer.address.toLowerCase(), nonce: `0x${"f2".repeat(32)}` };
  const [ra, rb] = await Promise.all([postPay(hA), postPay(hB)]);
  assert.equal(ra.status, 200, JSON.stringify(await ra.clone().json()));
  const rbBody = await rb.json();
  assert.equal(rbBody.charged, false);
  if (rb.status === 409) {
    assert.equal(rbBody.error, "seller_plan_payment_open", JSON.stringify(rbBody));
  } else {
    assert.equal(rb.status, 200, JSON.stringify(rbBody));
    assert.equal(rbBody.error, "seller_plan_already_paid", JSON.stringify(rbBody));
  }
  assert.equal(settles.length, 1);
  assert.ok(await store.isBrowserRefusedAuthorization(keyB));
}

test("vt_planpay_1220: browser race after verifying-state SQL does not settle twice", async () => {
  await runVtPlanpay1220MemoryRace(true);
});

test("vt_planpay_1220: browser race before verifying-state SQL does not settle twice", async () => {
  await runVtPlanpay1220MemoryRace(false);
});

test("buyer check 1222: a signature used elsewhere does not claim that no payment was taken", async () => {
  const { sellerPlanPayRefusalMessage } = await import("@/lib/billing/seller-plan-browser");
  for (const error of ["payment_already_used", "used_elsewhere"]) {
    const message = sellerPlanPayRefusalMessage({ charged: false, error });
    assert.doesNotMatch(message, /No payment was taken/, error);
    assert.match(message, /Check the wallet history/, error);
  }
});
