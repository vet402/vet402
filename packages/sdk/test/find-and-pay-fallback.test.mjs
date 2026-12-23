// Audit scenarios for findAndPay. No network, no chain, no real payment.
// Once a candidate is signed, this call does not sign the next one.
import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { findAndPay, AUTHORIZATION_USED_TOPIC } from "../dist/index.js";
import { world, payToOf, USDC } from "./_safe-pay-harness.mjs";

const A = "https://a.example/v1/q";
const B = "https://b.example/v1/q";
const C = "https://c.example/v1/q";
const RPC = "https://rpc.example/base";
const PAYER = "0xDB62BD202914609830fA656F87996b91be3Aa673";
const H = "f".repeat(64);
const pad = (h) => h.toLowerCase().replace(/^0x/, "").padStart(64, "0");
const allow = (i, over = {}) => ({ verdict: "ALLOW", amount: "10000", payTo: payToOf(i), hash: H, ...over });
const txOf = (url) => `0x${createHash("sha256").update(url).digest("hex")}`;

function memoryStore() {
  const map = new Map();
  return {
    get: (key) => map.get(key),
    put: (key, value) => {
      map.set(key, value);
    },
  };
}

function b64(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64");
}

function withFind(sellers, alternatives, alter) {
  const w = world(sellers);
  const fetchImpl = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/api/v1/find")) {
      return new Response(JSON.stringify({ alternatives: alternatives.map((item) => ({ url: item })) }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (alter) {
      const replaced = await alter(url, init, () => w.fetchImpl(input, init));
      if (replaced !== undefined) return replaced;
    }
    return w.fetchImpl(input, init);
  };
  return { w, fetchImpl };
}

function payOpts(w, fetchImpl, over = {}) {
  return { account: w.signer, fetch: fetchImpl, signatureStore: memoryStore(), ...over };
}

/** Fake Base RPC: `authorizationState` and optional receipts for settlement txs. */
function chainRpcFetch(inner, chain) {
  const pad = (h) => h.toLowerCase().replace(/^0x/, "").padStart(64, "0");
  return async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === RPC) {
      const { method, params, id } = JSON.parse(init.body);
      if (chain.broken) return new Response("bad gateway", { status: 502 });
      let result;
      if (method === "eth_getTransactionReceipt") {
        result = chain.receipts[params[0]] ?? null;
      } else if (method === "eth_getBlockByNumber") {
        result = { number: `0x${chain.head.toString(16)}`, timestamp: `0x${chain.time.toString(16)}` };
      } else if (method === "eth_call") {
        const nonce = `0x${params[0].data.slice(-64)}`;
        result = `0x${pad(chain.used.has(nonce.toLowerCase()) ? "0x1" : "0x0")}`;
      } else {
        throw new Error(`unexpected rpc ${method}`);
      }
      return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), { status: 200, headers: { "content-type": "application/json" } });
    }
    const res = await inner(input, init);
    const paid = new Headers(init?.headers).has("payment-signature");
    if (paid && res.headers.get("payment-response")) {
      const pr = JSON.parse(Buffer.from(res.headers.get("payment-response"), "base64").toString());
      const nonce = chain.lastNonce ?? lastNonceFromSigner();
      if (pr.transaction && nonce) {
        const lower = nonce.toLowerCase();
        chain.used.add(lower);
        chain.receipts[pr.transaction] = {
          status: "0x1",
          logs: [{ address: USDC, topics: [AUTHORIZATION_USED_TOPIC, `0x${pad(PAYER)}`, lower] }],
        };
      }
    }
    return res;
  };
}

let lastNonceFromSigner = () => null;
function signerWithNonce(base) {
  let lastNonce = null;
  lastNonceFromSigner = () => lastNonce;
  const signer = {
    address: base.address,
    signTypedData: async (t) => {
      if (t.primaryType === "TransferWithAuthorization") lastNonce = t.message.nonce;
      return base.signTypedData(t);
    },
  };
  return { signer, lastNonce: () => lastNonce };
}

function rejectPayment(status, settlement) {
  return new Response("{}", {
    status,
    headers: {
      "content-type": "application/json",
      ...(settlement === undefined ? {} : { "payment-response": b64(settlement) }),
    },
  });
}

test("1 timeout after signing aborts the payment request and does not sign the next candidate", async () => {
  const late = { signalPresent: false, aborted: false, settled: false };
  const { w, fetchImpl } = withFind({ [A]: allow(0), [B]: allow(1) }, [A, B], async (url, init, next) => {
    const headers = new Headers(init?.headers);
    if (url === A && headers.has("payment-signature")) {
      late.signalPresent = init?.signal != null;
      if (init?.signal) init.signal.addEventListener("abort", () => { late.aborted = true; });
      await new Promise((resolve) => setTimeout(resolve, 250));
      late.settled = true;
      return next();
    }
    return undefined;
  });
  const r = await findAndPay({ q: "weather" }, undefined, payOpts(w, fetchImpl, { paidResponseTimeoutMs: 40 }));
  assert.equal(late.signalPresent, true);
  assert.equal(late.aborted, true);
  assert.equal(r.status, "paid_outcome_unknown");
  assert.equal(r.evidence.url, A);
  assert.equal(r.evidence.txHash, null);
  assert.match(r.evidence.nonce, /^0x[0-9a-fA-F]{64}$/);
  assert.equal(r.evidence.response.status, null);
  assert.equal(r.evidence.response.deliveryReason, "no_response");
  assert.equal(w.seen.eip3009.length, 1);
  assert.equal(w.seen.eip3009[0].to, payToOf(0));
  assert.equal(r.spentUsd, 0.01);
  assert.equal(w.seen.paidRequests.includes(B), false);
});

test("2 a dropped connection after signing does not sign the next candidate", async () => {
  const { w, fetchImpl } = withFind({ [A]: allow(0), [B]: allow(1) }, [A, B], async (url, init) => {
    const headers = new Headers(init?.headers);
    if (url === A && headers.has("payment-signature")) throw new TypeError("socket hang up");
    return undefined;
  });
  const r = await findAndPay({ q: "weather" }, undefined, payOpts(w, fetchImpl));
  assert.equal(r.status, "paid_outcome_unknown");
  assert.equal(r.evidence.url, A);
  assert.equal(r.evidence.txHash, null);
  assert.match(r.evidence.nonce, /^0x[0-9a-fA-F]{64}$/);
  assert.equal(w.seen.eip3009.length, 1);
  assert.equal(w.seen.paidRequests.includes(B), false);
});

test("3 an explicit rejection still counts toward maxUsd and does not sign past it", async () => {
  const alter = async (url, init) => {
    const headers = new Headers(init?.headers);
    if (url === A && headers.has("payment-signature")) {
      return rejectPayment(402, { success: false, errorReason: "insufficient_funds", transaction: "" });
    }
    return undefined;
  };
  const sellers = { [A]: allow(0), [B]: allow(1) };
  const exact = withFind(sellers, [A, B], alter);
  const atCap = await findAndPay({ q: "weather" }, undefined, payOpts(exact.w, exact.fetchImpl, { maxUsd: 0.01 }));
  assert.equal(exact.w.seen.eip3009.length, 1);
  assert.equal(atCap.spentUsd, 0.01);
  assert.ok(atCap.reasonCodes.includes("budget_exhausted"));
  assert.equal(exact.w.seen.paidRequests.includes(B), false);

  const between = withFind(sellers, [A, B], alter);
  const mid = await findAndPay({ q: "weather" }, undefined, payOpts(between.w, between.fetchImpl, { maxUsd: 0.015 }));
  assert.equal(between.w.seen.eip3009.length, 1);
  assert.equal(mid.spentUsd, 0.01);
  assert.equal(between.w.seen.eip3009[0].to, payToOf(0));
});

test("4 a settlement transaction with a body that fails to read does not sign the next candidate", async () => {
  const { w, fetchImpl } = withFind({ [A]: allow(0), [B]: allow(1) }, [A, B], async (url, init, next) => {
    const headers = new Headers(init?.headers);
    if (url === A && headers.has("payment-signature")) {
      const ok = await next();
      return new Response(new ReadableStream({
        pull(controller) {
          controller.error(new TypeError("connection reset during body"));
        },
      }), { status: ok.status, headers: ok.headers });
    }
    return undefined;
  });
  const r = await findAndPay({ q: "weather" }, undefined, payOpts(w, fetchImpl));
  assert.equal(r.status, "paid_outcome_unknown");
  assert.equal(r.evidence.txHash, txOf(A));
  assert.match(r.evidence.nonce, /^0x[0-9a-fA-F]{64}$/);
  assert.equal(r.evidence.response.status, 200);
  assert.equal(r.evidence.response.deliveryReason, "incomplete_body");
  assert.equal(w.seen.eip3009.length, 1);
  assert.equal(w.seen.paidRequests.includes(B), false);
  assert.equal(r.spentUsd, 0.01);
});

test("5 a paid body of the wrong type does not sign the next candidate", async () => {
  const { w, fetchImpl } = withFind(
    { [A]: allow(0, { paid: "wrongType" }), [B]: allow(1) },
    [A, B],
  );
  const r = await findAndPay({ q: "weather" }, undefined, payOpts(w, fetchImpl));
  assert.equal(r.status, "paid_delivered_unexpected");
  assert.equal(r.evidence.url, A);
  assert.equal(r.evidence.txHash, txOf(A));
  assert.match(r.evidence.nonce, /^0x[0-9a-fA-F]{64}$/);
  assert.equal(r.evidence.response.status, 200);
  assert.equal(r.evidence.response.contentType, "text/html");
  assert.equal(r.evidence.response.deliveryReason, "content_type_mismatch");
  assert.equal(w.seen.eip3009.length, 1);
  assert.equal(w.seen.paidRequests.includes(B), false);
});

test("6 a delivered answer stops the walk on that candidate", async () => {
  const { w, fetchImpl } = withFind({ [A]: allow(0), [B]: allow(1) }, [A, B]);
  const r = await findAndPay({ q: "weather" }, undefined, payOpts(w, fetchImpl));
  assert.equal(r.status, "paid");
  assert.equal(r.finalUrl, A);
  assert.equal(r.evidence.url, A);
  assert.equal(r.evidence.txHash, txOf(A));
  assert.equal(r.evidence.response.status, 200);
  assert.equal(r.evidence.response.deliveryReason, "ok");
  assert.equal(w.seen.eip3009.length, 1);
  assert.equal(w.seen.paidRequests.includes(B), false);
});

test("7 WARN and BLOCK are not signed, and BLOCK's own alternative is not called", async () => {
  const warn = withFind(
    { [A]: { verdict: "WARN", amount: "10000", payTo: payToOf(0), hash: H }, [B]: allow(1) },
    [A, B],
  );
  const warned = await findAndPay({ q: "weather" }, undefined, payOpts(warn.w, warn.fetchImpl));
  assert.equal(warned.status, "paid");
  assert.equal(warned.finalUrl, B);
  assert.deepEqual(warn.w.seen.eip3009.map((s) => s.to), [payToOf(1)]);

  const block = withFind(
    {
      [A]: { verdict: "BLOCK", amount: "10000", payTo: payToOf(0), hash: H, alternatives: [{ url: C, hash: H }] },
      [B]: allow(1),
      [C]: allow(2),
    },
    [A, B],
  );
  const blocked = await findAndPay({ q: "weather" }, undefined, payOpts(block.w, block.fetchImpl));
  assert.equal(blocked.status, "paid");
  assert.equal(blocked.finalUrl, B);
  assert.equal(block.w.seen.seller.some((s) => s.url === C), false);
  assert.deepEqual(block.w.seen.eip3009.map((s) => s.to), [payToOf(1)]);
});

test("8 the same candidate URL is not signed twice in one list", async () => {
  const { w, fetchImpl } = withFind(
    { [A]: allow(0), [B]: allow(1) },
    [A, `${A}#again`, B],
    async (url, init) => {
      const headers = new Headers(init?.headers);
      if (url === A && headers.has("payment-signature")) {
        return rejectPayment(402, { success: false, errorReason: "invalid_payment", network: "eip155:8453" });
      }
      return undefined;
    },
  );
  const r = await findAndPay({ q: "weather" }, undefined, payOpts(w, fetchImpl));
  assert.equal(r.status, "paid_outcome_unknown");
  assert.equal(r.evidence.url, A);
  assert.equal(r.evidence.txHash, null);
  assert.equal(w.seen.eip3009.filter((s) => s.to === payToOf(0)).length, 1);
  assert.equal(w.seen.eip3009.filter((s) => s.to === payToOf(1)).length, 0);
  assert.equal(w.seen.paidRequests.includes(B), false);
});

test("9 a second findAndPay call does not sign the same candidate again", async () => {
  const sellers = { [A]: allow(0, { paid: "fail500" }), [B]: allow(1) };
  const { w, fetchImpl } = withFind(sellers, [A, B]);
  const once = () => findAndPay({ q: "weather" }, undefined, {
    account: w.signer,
    fetch: fetchImpl,
    maxCandidates: 1,
  });
  const first = await once();
  assert.equal(first.status, "paid_outcome_unknown");
  assert.equal(w.seen.eip3009.length, 1);
  const nonce = first.evidence.nonce;
  const second = await once();
  assert.equal(second.status, "paid_outcome_unknown");
  assert.equal(second.evidence.nonce, nonce);
  assert.equal(second.evidence.url, A);
  assert.equal(w.seen.eip3009.length, 1);
  assert.equal(w.seen.paidRequests.includes(B), false);
});

function decodeAuth(header) {
  const body = JSON.parse(Buffer.from(header, "base64").toString());
  const auth = body.payload?.authorization;
  return { validBefore: Number(auth.validBefore), nonce: auth.nonce };
}

test("audit 6: a 402 with no transaction after a signature stops and does not sign the next candidate", async () => {
  const auths = [];
  const { w, fetchImpl } = withFind({ [A]: allow(0), [B]: allow(1) }, [A, B], async (url, init) => {
    const headers = new Headers(init?.headers);
    const paid = headers.get("payment-signature");
    if (url === A && paid) {
      auths.push(decodeAuth(paid));
      return new Response("no", { status: 402, headers: { "content-type": "application/json" } });
    }
    return undefined;
  });
  const opts = payOpts(w, fetchImpl, { maxUsd: 0.02 });
  const r = await findAndPay({ q: "weather" }, undefined, opts);
  assert.equal(r.status, "paid_outcome_unknown");
  assert.equal(r.finalUrl, A);
  assert.equal(r.spentUsd, 0.01);
  assert.equal(r.evidence.url, A);
  assert.equal(r.evidence.txHash, null);
  assert.equal(r.evidence.nonce, auths[0].nonce);
  assert.equal(r.evidence.response.status, 402);
  assert.equal(r.evidence.response.deliveryReason, "status_not_2xx");
  assert.equal(auths[0].validBefore > Math.floor(Date.now() / 1000), true);
  assert.equal(w.seen.eip3009.length, 1);
  assert.equal(w.seen.eip3009[0].to, payToOf(0));
  assert.equal(w.seen.paidRequests.includes(B), false);
  const second = await findAndPay({ q: "weather" }, undefined, opts);
  assert.equal(second.status, "paid_outcome_unknown");
  assert.equal(second.reasonCodes.includes("already_signed"), true);
  assert.equal(w.seen.eip3009.length, 1);
});

test("audit 7: success false with no transaction stops even when the body arrived", async () => {
  const auths = [];
  const { w, fetchImpl } = withFind({ [A]: allow(0), [B]: allow(1) }, [A, B], async (url, init) => {
    const headers = new Headers(init?.headers);
    const paid = headers.get("payment-signature");
    if (url === A && paid) {
      auths.push(decodeAuth(paid));
      return new Response('{"answer":1}', {
        status: 200,
        headers: {
          "content-type": "application/json",
          "payment-response": b64({ success: false, transaction: "", errorReason: "insufficient_funds", network: "eip155:8453" }),
        },
      });
    }
    return undefined;
  });
  const r = await findAndPay({ q: "weather" }, undefined, payOpts(w, fetchImpl, { maxUsd: 0.02 }));
  assert.equal(r.status, "failed");
  assert.equal(r.finalUrl, A);
  assert.deepEqual(await r.response.json(), { answer: 1 });
  assert.equal(r.spentUsd, 0.01);
  assert.equal(r.evidence.url, A);
  assert.equal(r.evidence.txHash, null);
  assert.equal(r.evidence.nonce, auths[0].nonce);
  assert.equal(r.evidence.response.status, 200);
  assert.equal(r.evidence.response.deliveryReason, "ok");
  assert.equal(auths[0].validBefore > Math.floor(Date.now() / 1000), true);
  assert.equal(w.seen.eip3009.length, 1);
  assert.equal(w.seen.paidRequests.includes(B), false);
  assert.equal(r.undelivered.length, 0);
});

test("a settlement transaction stops the walk even when the facilitator says success is false", async () => {
  const { w, fetchImpl } = withFind({ [A]: allow(0), [B]: allow(1) }, [A, B], async (url, init) => {
    const headers = new Headers(init?.headers);
    if (url === A && headers.has("payment-signature")) {
      return rejectPayment(402, { success: false, transaction: txOf(A), errorReason: "late", network: "eip155:8453" });
    }
    return undefined;
  });
  const r = await findAndPay({ q: "weather" }, undefined, payOpts(w, fetchImpl));
  assert.equal(r.status, "paid_delivered_unexpected");
  assert.equal(r.evidence.txHash, txOf(A));
  assert.equal(w.seen.eip3009.length, 1);
});

test("the same URL with a different request body may be signed, and the same body may not", async () => {
  const Repeat = "https://repeat-body.example/v1/q";
  const { w, fetchImpl } = withFind(
    { [Repeat]: allow(0, { paid: "fail500" }) },
    [Repeat],
  );
  const store = memoryStore();
  const first = await findAndPay({ q: "weather" }, { method: "POST", body: "one" }, {
    account: w.signer,
    fetch: fetchImpl,
    maxCandidates: 1,
    signatureStore: store,
  });
  assert.equal(first.status, "paid_outcome_unknown");
  const second = await findAndPay({ q: "weather" }, { method: "POST", body: "one" }, {
    account: w.signer,
    fetch: fetchImpl,
    maxCandidates: 1,
    signatureStore: store,
  });
  assert.equal(second.evidence.nonce, first.evidence.nonce);
  assert.equal(w.seen.eip3009.length, 1);
  const third = await findAndPay({ q: "weather" }, { method: "POST", body: "two" }, {
    account: w.signer,
    fetch: fetchImpl,
    maxCandidates: 1,
    signatureStore: store,
  });
  assert.equal(third.status, "paid_outcome_unknown");
  assert.notEqual(third.evidence.nonce, first.evidence.nonce);
  assert.equal(w.seen.eip3009.length, 2);
});

test("chain used but the answer body was cut: second findAndPay signs nothing and paymentState is paid", async () => {
  const chain = { time: Math.floor(Date.now() / 1000), head: 100, used: new Set(), receipts: {}, broken: false, lastNonce: null };
  let lastNonce = () => null;
  const { w, fetchImpl: inner } = withFind({ [A]: allow(0), [B]: allow(1) }, [A, B], async (url, init, next) => {
    const headers = new Headers(init?.headers);
    if (url === A && headers.has("payment-signature")) {
      const ok = await next();
      chain.lastNonce = lastNonce();
      if (chain.lastNonce) chain.used.add(chain.lastNonce.toLowerCase());
      return new Response(new ReadableStream({
        pull(c) { c.error(new TypeError("connection reset during body")); },
      }), { status: ok.status, headers: ok.headers });
    }
    return undefined;
  });
  const wrapped = signerWithNonce(w.signer);
  lastNonce = wrapped.lastNonce;
  w.signer = wrapped.signer;
  const fetchImpl = chainRpcFetch(inner, chain);
  const store = memoryStore();
  const opts = payOpts(w, fetchImpl, { signatureStore: store, maxCandidates: 1, rpcUrl: RPC, chainCheckMs: 0 });
  const first = await findAndPay({ q: "weather" }, undefined, opts);
  assert.equal(first.status, "paid_outcome_unknown");
  assert.equal(first.paymentState, "paid");
  assert.equal(first.evidence.txHash, txOf(A));
  assert.equal(w.seen.eip3009.length, 1);
  const second = await findAndPay({ q: "weather" }, undefined, opts);
  assert.equal(second.paymentState, "paid");
  assert.equal(w.seen.eip3009.length, 1);
});

test("a receipt hash with an unreadable chain: may_have_paid, separate from a bare 500", async () => {
  const chain = { time: Math.floor(Date.now() / 1000), head: 100, used: new Set(), receipts: {}, broken: true, lastNonce: null };
  let lastNonce = () => null;
  const { w, fetchImpl: inner } = withFind({ [A]: allow(0) }, [A], async (url, init, next) => {
    const headers = new Headers(init?.headers);
    if (url === A && headers.has("payment-signature")) {
      const ok = await next();
      chain.lastNonce = lastNonce();
      return new Response("boom", { status: 500, headers: ok.headers });
    }
    return undefined;
  });
  const wrapped = signerWithNonce(w.signer);
  lastNonce = wrapped.lastNonce;
  w.signer = wrapped.signer;
  const fetchImpl = chainRpcFetch(inner, chain);
  const store = memoryStore();
  const opts = payOpts(w, fetchImpl, { signatureStore: store, maxCandidates: 1, rpcUrl: RPC, chainCheckMs: 0 });
  const first = await findAndPay({ q: "weather" }, undefined, opts);
  assert.equal(first.paymentState, "may_have_paid");
  assert.equal(first.evidence.txHash, txOf(A));
  const failOnly = withFind({ [A]: allow(0, { paid: "fail500" }) }, [A]);
  const failFirst = await findAndPay({ q: "other" }, undefined, payOpts(failOnly.w, failOnly.fetchImpl, { signatureStore: memoryStore(), maxCandidates: 1 }));
  assert.equal(failFirst.paymentState, "may_have_paid");
  assert.equal(failFirst.evidence.txHash, null);
  const second = await findAndPay({ q: "weather" }, undefined, opts);
  assert.equal(second.paymentState, "may_have_paid");
  assert.equal(w.seen.eip3009.length, 1);
});

test("after a full delivery the same job may be purchased again", async () => {
  const { w, fetchImpl } = withFind({ [A]: allow(0) }, [A]);
  const store = memoryStore();
  const opts = payOpts(w, fetchImpl, { signatureStore: store, maxCandidates: 1 });
  assert.equal((await findAndPay({ q: "weather" }, undefined, opts)).paymentState, "paid");
  assert.equal((await findAndPay({ q: "weather" }, undefined, opts)).paymentState, "paid");
  assert.equal(w.seen.eip3009.length, 2);
});
