// findAndPay(): unit tests against a fake find and fake sellers. No network, no money.
// These tests fail if the walk pays a blocked seller, pays one URL twice, keeps going after the
// budget, or pays the next row after any signature.
import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createFindAndPaySignatureStore, findAndPay } from "../dist/index.js";
import { world, payToOf } from "./_safe-pay-harness.mjs";

const A = "https://a.example/v1/q";
const B = "https://b.example/v1/q";
const C = "https://c.example/v1/q";
const H = "f".repeat(64);

const allow = (i, over = {}) => ({ verdict: "ALLOW", amount: "10000", payTo: payToOf(i), hash: H, ...over });
const txOf = (url) => `0x${createHash("sha256").update(url).digest("hex")}`;
const store = () => createFindAndPaySignatureStore();
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64");
const rejected = () => new Response("{}", {
  status: 402,
  headers: { "payment-response": b64({ success: false, errorReason: "insufficient_funds", network: "eip155:8453" }) },
});

function withFind(sellers, alternatives) {
  const w = world(sellers);
  const findUrls = [];
  const fetchImpl = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/api/v1/find")) {
      findUrls.push(url);
      return new Response(JSON.stringify({ alternatives: alternatives.map((item) => ({ url: item })) }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return w.fetchImpl(input, init);
  };
  return { ...w, fetchImpl, findUrls };
}

test("a paid empty body stops the walk and does not pay the next candidate", async () => {
  const w = withFind(
    { [A]: allow(0, { paid: "empty" }), [B]: allow(1) },
    [A, B],
  );
  const r = await findAndPay({ q: "weather" }, undefined, { account: w.signer, fetch: w.fetchImpl, signatureStore: store() });
  assert.equal(w.findUrls.length, 1);
  const find = new URL(w.findUrls[0]);
  assert.equal(find.pathname, "/api/v1/find");
  assert.equal(find.searchParams.get("q"), "weather");
  assert.equal(find.searchParams.get("url"), null);
  assert.equal(r.status, "paid_outcome_unknown");
  assert.equal(r.finalUrl, A);
  assert.equal(r.evidence.txHash, txOf(A));
  assert.match(r.evidence.nonce, /^0x[0-9a-fA-F]{64}$/);
  assert.equal(r.undelivered.length, 1);
  assert.equal(r.undelivered[0].url, A);
  assert.equal(r.undelivered[0].txHash, txOf(A));
  assert.equal(r.undelivered[0].response.status, 200);
  assert.equal(await r.undelivered[0].response.text(), "");
  assert.equal(r.undelivered[0].receipt.message.txHash, txOf(A));
  assert.equal(r.undelivered[0].receipt.message.delivered, false);
  assert.equal(r.spentUsd, 0.01);
  assert.deepEqual(w.seen.eip3009.map((s) => s.to), [payToOf(0)]);
});

test("a signed 500 with no settlement stops the walk", async () => {
  const w = withFind(
    { [A]: allow(0, { paid: "fail500" }), [B]: allow(1, { paid: "fail500" }) },
    [A, B],
  );
  const r = await findAndPay({ q: "weather" }, undefined, { account: w.signer, fetch: w.fetchImpl, signatureStore: store() });
  assert.equal(r.status, "paid_outcome_unknown");
  assert.equal(r.finalUrl, A);
  assert.equal(r.undelivered.length, 1);
  assert.equal(r.undelivered[0].url, A);
  assert.equal(r.undelivered[0].response.status, 500);
  assert.equal(await r.undelivered[0].response.text(), "boom");
  assert.equal(r.undelivered[0].receipt.message.delivered, false);
  assert.equal(w.seen.eip3009.length, 1);
  assert.equal(w.seen.seller.some((s) => s.url === B && s.paid), false);
});

test("findAndPay stops once the signed total reaches maxUsd", async () => {
  const w = withFind(
    { [A]: allow(0), [B]: allow(1) },
    [A, B],
  );
  const fetchImpl = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === A && new Headers(init?.headers).has("payment-signature")) return rejected();
    return w.fetchImpl(input, init);
  };
  const r = await findAndPay({ q: "weather" }, undefined, { account: w.signer, fetch: fetchImpl, maxUsd: 0.01, signatureStore: store() });
  assert.equal(r.status, "paid_outcome_unknown");
  assert.equal(r.evidence.txHash, null);
  assert.equal(r.evidence.response.status, 402);
  assert.equal(r.undelivered.length, 1);
  assert.equal(r.undelivered[0].url, A);
  assert.equal(r.undelivered[0].response.status, 402);
  assert.equal(w.seen.eip3009.length, 1);
  assert.equal(w.seen.eip3009[0].to, payToOf(0));
  assert.equal(w.seen.seller.some((s) => s.url === B), false);
  assert.ok(r.reasonCodes.includes("budget_exhausted"));
});

test("the same candidate is not paid twice when find lists it again", async () => {
  const w = withFind(
    { [A]: allow(0), [B]: allow(1) },
    [A, `${A}#again`, B],
  );
  const fetchImpl = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === A && new Headers(init?.headers).has("payment-signature")) return rejected();
    return w.fetchImpl(input, init);
  };
  const r = await findAndPay({ q: "weather" }, undefined, { account: w.signer, fetch: fetchImpl, signatureStore: store() });
  assert.equal(r.status, "paid_outcome_unknown");
  assert.equal(r.evidence.url, A);
  assert.equal(w.seen.eip3009.filter((s) => s.to === payToOf(0)).length, 1);
  assert.equal(w.seen.eip3009.filter((s) => s.to === payToOf(1)).length, 0);
  assert.equal(w.seen.paidRequests.includes(B), false);
});

test("a candidate vet402 stops is not paid, and neither is that candidate's own alternative", async () => {
  const w = withFind(
    {
      [A]: { verdict: "BLOCK", amount: "10000", payTo: payToOf(0), hash: H, alternatives: [{ url: C, hash: H }] },
      [B]: allow(1),
      [C]: allow(2),
    },
    [A, B],
  );
  const r = await findAndPay({ url: "https://job.example/v1/weather" }, undefined, { account: w.signer, fetch: w.fetchImpl, signatureStore: store() });
  const find = new URL(w.findUrls[0]);
  assert.equal(find.searchParams.get("url"), "https://job.example/v1/weather");
  assert.equal(find.searchParams.get("q"), null);
  assert.equal(r.status, "paid");
  assert.equal(r.finalUrl, B);
  assert.equal(r.undelivered.length, 0);
  assert.equal(w.seen.seller.filter((s) => s.url === A && s.paid).length, 0);
  assert.equal(w.seen.seller.some((s) => s.url === C), false);
  assert.deepEqual(w.seen.paidRequests, [B]);
  assert.deepEqual(w.seen.eip3009.map((s) => s.to), [payToOf(1)]);
});

test("a paid seller that never answers stops the walk", async () => {
  const w = withFind({ [A]: allow(0), [B]: allow(1) }, [A, B]);
  const fetchImpl = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === A && new Headers(init?.headers).has("payment-signature")) return new Promise(() => {});
    return w.fetchImpl(input, init);
  };
  const r = await findAndPay({ q: "weather" }, undefined, {
    account: w.signer,
    fetch: fetchImpl,
    paidResponseTimeoutMs: 50,
    signatureStore: store(),
  });
  assert.equal(r.status, "paid_outcome_unknown");
  assert.equal(r.finalUrl, A);
  assert.equal(r.undelivered.length, 1);
  assert.equal(r.undelivered[0].url, A);
  assert.equal(r.undelivered[0].response, null);
  assert.equal(r.undelivered[0].reason, "no_response");
  assert.ok(r.undelivered[0].receipt);
  assert.equal(w.seen.eip3009.filter((s) => s.to === payToOf(1)).length, 0);
});

test("a body that arrives without a settlement id stops the walk and is not labeled paid", async () => {
  const w = withFind(
    { [A]: allow(0, { paid: "noTx" }), [B]: allow(1) },
    [A, B],
  );
  const r = await findAndPay({ q: "weather" }, undefined, { account: w.signer, fetch: w.fetchImpl, signatureStore: store() });
  assert.equal(r.status, "failed");
  assert.equal(r.finalUrl, A);
  assert.deepEqual(await r.response.json(), { x: 1 });
  assert.equal(r.undelivered.length, 0);
  assert.equal(w.seen.seller.some((s) => s.url === B), false);
  assert.deepEqual(w.seen.eip3009.map((s) => s.to), [payToOf(0)]);
});

test("the default candidate cap leaves the third find row unpaid", async () => {
  const w = withFind(
    {
      [A]: allow(0),
      [B]: allow(1),
      [C]: allow(2),
    },
    [A, B, C],
  );
  const fetchImpl = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if ((url === A || url === B) && new Headers(init?.headers).has("payment-signature")) return rejected();
    return w.fetchImpl(input, init);
  };
  const r = await findAndPay({ q: "weather" }, undefined, { account: w.signer, fetch: fetchImpl, signatureStore: store() });
  assert.equal(r.status, "paid_outcome_unknown");
  assert.equal(r.undelivered.length, 1);
  assert.equal(w.seen.eip3009.length, 1);
  assert.equal(w.seen.seller.some((s) => s.url === B), false);
  assert.equal(w.seen.seller.some((s) => s.url === C), false);
  assert.ok(r.reasonCodes.includes("max_candidates"));
});
