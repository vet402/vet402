// findAndPay(): unit tests against a fake find and fake sellers. No network, no money.
// These tests did not exist before findAndPay. They fail if the walk pays a blocked seller,
// pays one URL twice, keeps going after the budget, or stops on the first miss.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { findAndPay } from "../dist/index.js";
import { world, payToOf } from "./_safe-pay-harness.mjs";

const A = "https://a.example/v1/q";
const B = "https://b.example/v1/q";
const C = "https://c.example/v1/q";
const H = "f".repeat(64);

const allow = (i, over = {}) => ({ verdict: "ALLOW", amount: "10000", payTo: payToOf(i), hash: H, ...over });
const txOf = (url) => `0x${createHash("sha256").update(url).digest("hex")}`;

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

test("the first paid answer has no body, so findAndPay pays the next find candidate", async () => {
  const w = withFind(
    { [A]: allow(0, { paid: "empty" }), [B]: allow(1) },
    [A, B],
  );
  const r = await findAndPay({ q: "weather" }, undefined, { account: w.signer, fetch: w.fetchImpl });
  assert.equal(w.findUrls.length, 1);
  const find = new URL(w.findUrls[0]);
  assert.equal(find.pathname, "/api/v1/find");
  assert.equal(find.searchParams.get("q"), "weather");
  assert.equal(find.searchParams.get("url"), null);
  assert.equal(r.status, "paid");
  assert.equal(r.finalUrl, B);
  assert.deepEqual(await r.response.json(), { answer: 42 });
  assert.equal(r.undelivered.length, 1);
  assert.equal(r.undelivered[0].url, A);
  assert.equal(r.undelivered[0].txHash, txOf(A));
  assert.equal(r.undelivered[0].response.status, 200);
  assert.equal(await r.undelivered[0].response.text(), "");
  assert.equal(r.undelivered[0].receipt.message.txHash, txOf(A));
  assert.equal(r.undelivered[0].receipt.message.delivered, false);
  assert.equal(r.spentUsd, 0.02);
  assert.deepEqual(w.seen.eip3009.map((s) => s.to), [payToOf(0), payToOf(1)]);
});

test("every candidate misses, and each paid miss keeps its response", async () => {
  const w = withFind(
    { [A]: allow(0, { paid: "fail500" }), [B]: allow(1, { paid: "fail500" }) },
    [A, B],
  );
  const r = await findAndPay({ q: "weather" }, undefined, { account: w.signer, fetch: w.fetchImpl });
  assert.equal(r.status, "failed");
  assert.equal(r.finalUrl, null);
  assert.equal(r.response, null);
  assert.equal(r.undelivered.length, 2);
  assert.deepEqual(r.undelivered.map((m) => m.url), [A, B]);
  assert.equal(r.undelivered[0].response.status, 500);
  assert.equal(await r.undelivered[0].response.text(), "boom");
  assert.equal(r.undelivered[1].response.status, 500);
  assert.ok(r.undelivered[0].receipt);
  assert.ok(r.undelivered[1].receipt);
  assert.equal(r.undelivered[0].receipt.message.delivered, false);
  assert.equal(w.seen.eip3009.length, 2);
});

test("findAndPay stops once the signed total reaches maxUsd", async () => {
  const w = withFind(
    { [A]: allow(0, { paid: "fail500" }), [B]: allow(1) },
    [A, B],
  );
  const r = await findAndPay({ q: "weather" }, undefined, { account: w.signer, fetch: w.fetchImpl, maxUsd: 0.01 });
  assert.equal(r.status, "failed");
  assert.equal(r.undelivered.length, 1);
  assert.equal(r.undelivered[0].url, A);
  assert.equal(r.undelivered[0].response.status, 500);
  assert.equal(w.seen.eip3009.length, 1);
  assert.equal(w.seen.eip3009[0].to, payToOf(0));
  assert.equal(w.seen.seller.some((s) => s.url === B), false);
  assert.ok(r.reasonCodes.includes("budget_exhausted"));
});

test("the same candidate is not paid twice when find lists it again", async () => {
  const w = withFind(
    { [A]: allow(0, { paid: "fail500" }), [B]: allow(1) },
    [A, `${A}#again`, B],
  );
  const r = await findAndPay({ q: "weather" }, undefined, { account: w.signer, fetch: w.fetchImpl });
  assert.equal(r.status, "paid");
  assert.equal(r.finalUrl, B);
  assert.equal(w.seen.eip3009.filter((s) => s.to === payToOf(0)).length, 1);
  assert.equal(w.seen.eip3009.filter((s) => s.to === payToOf(1)).length, 1);
  assert.equal(w.seen.seller.filter((s) => s.url === A && s.paid).length, 1);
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
  const r = await findAndPay({ url: "https://job.example/v1/weather" }, undefined, { account: w.signer, fetch: w.fetchImpl });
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

test("a paid seller that never answers is kept, and the next candidate is paid", async () => {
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
  });
  assert.equal(r.status, "paid");
  assert.equal(r.finalUrl, B);
  assert.equal(r.undelivered.length, 1);
  assert.equal(r.undelivered[0].url, A);
  assert.equal(r.undelivered[0].response, null);
  assert.equal(r.undelivered[0].reason, "no_response");
  assert.ok(r.undelivered[0].receipt);
  assert.equal(w.seen.eip3009.filter((s) => s.to === payToOf(1)).length, 1);
});

test("a body that arrives without a settlement id stops the walk and is not labeled paid", async () => {
  const w = withFind(
    { [A]: allow(0, { paid: "noTx" }), [B]: allow(1) },
    [A, B],
  );
  const r = await findAndPay({ q: "weather" }, undefined, { account: w.signer, fetch: w.fetchImpl });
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
      [A]: allow(0, { paid: "fail500" }),
      [B]: allow(1, { paid: "fail500" }),
      [C]: allow(2),
    },
    [A, B, C],
  );
  const r = await findAndPay({ q: "weather" }, undefined, { account: w.signer, fetch: w.fetchImpl });
  assert.equal(r.status, "failed");
  assert.equal(r.undelivered.length, 2);
  assert.equal(w.seen.eip3009.length, 2);
  assert.equal(w.seen.seller.some((s) => s.url === C), false);
  assert.ok(r.reasonCodes.includes("max_candidates"));
});
