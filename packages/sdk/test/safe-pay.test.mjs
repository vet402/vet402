// safePay(): unit tests against fake sellers and a fake vet402. No network, no money.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { safePay, wrapFetchWithSafePay, SafePayError, pay } from "../dist/index.js";
import { SDK_SAFEPAY_USER_AGENT, SDK_USER_AGENT } from "../dist/user-agent.js";
import { world, payToOf } from "./_safe-pay-harness.mjs";

const A = "https://a.example/v1/q";
const B = "https://b.example/v1/q";
const C = "https://c.example/v1/q";
const D = "https://d.example/v1/q";
const E = "https://e.example/v1/q";
const H = "f".repeat(64);
const H2 = "e".repeat(64);

const allow = (i, over = {}) => ({ verdict: "ALLOW", amount: "10000", payTo: payToOf(i), hash: H, ...over });
const blockWith = (alts, over = {}) => ({ verdict: "BLOCK", amount: "10000", payTo: payToOf(0), hash: H, alternatives: alts, ...over });

test("S1 ALLOW: one attempt, paid, nothing else tried", async () => {
  const w = world({ [A]: allow(0, { alternatives: [{ url: B, hash: H }] }), [B]: allow(1) });
  const r = await safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl });
  assert.equal(r.status, "paid");
  assert.equal(r.finalUrl, A);
  assert.equal(r.attempts.length, 1);
  assert.equal(w.seen.eip3009.length, 1);
  assert.equal(r.spentUsd, 0.01);
  assert.deepEqual(await r.response.json(), { answer: 42 });
  assert.deepEqual(r.delivery, { delivered: true, shapeMatches: null, reason: "ok" });
  assert.equal(r.receipt.message.verdict, "ALLOW");
  assert.equal(r.refundRequest, null);
});

test("S2 BLOCK: alternatives are tried in vet402's order and the first that pays ends the call", async () => {
  const w = world({
    [A]: blockWith([{ url: B, hash: H }, { url: C, hash: H }, { url: D, hash: H }]),
    [B]: allow(1, { verdict: "BLOCK" }),
    [C]: allow(2),
    [D]: allow(3),
  });
  const r = await safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl });
  assert.equal(r.status, "paid");
  assert.deepEqual(r.attempts.map((a) => [a.url, a.role, a.outcome]), [
    [A, "original", "refused"],
    [B, "alternative", "refused"],
    [C, "alternative", "paid"],
  ]);
  assert.equal(r.finalUrl, C);
  assert.deepEqual(w.seen.paidRequests, [C]);
  assert.deepEqual(r.alternatives.map((c) => [c.resourceUrl, c.notPaidBecause]), [[D, "not_tried"]]);
});

test("S3 WARN and no record also start the fallback, and pay() itself is unchanged for WARN", async () => {
  const w = world({ [A]: blockWith([{ url: B, hash: H }], { verdict: "WARN" }), [B]: allow(1) });
  const plain = await pay(A, undefined, { account: w.signer, fetch: w.fetchImpl });
  assert.equal(plain.status, "refused");
  const r = await safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl });
  assert.equal(r.status, "paid");
  assert.equal(r.finalUrl, B);

  const n = world({ [A]: { verdict: "NONE", amount: "10000", payTo: payToOf(0) } });
  const r2 = await safePay(A, undefined, { account: n.signer, fetch: n.fetchImpl });
  assert.equal(r2.status, "refused");
  assert.equal(r2.attempts.length, 1);
  assert.deepEqual(r2.alternatives, []);
  assert.equal(n.seen.eip3009.length, 0);
});

test("S4 maxUsd caps the total: an alternative priced above what is left is refused unsigned, a cheaper one pays", async () => {
  const w = world({
    [A]: blockWith([{ url: B, hash: H }, { url: C, hash: H }]),
    [B]: allow(1, { amount: "600000" }),
    [C]: allow(2, { amount: "400000" }),
  });
  const r = await safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl, maxUsd: 0.5 });
  assert.equal(r.status, "paid");
  assert.deepEqual(r.attempts.map((a) => a.reasonCodes.includes("price_above_ceiling")), [false, true, false]);
  assert.equal(r.finalUrl, C);
  assert.equal(r.spentUsd, 0.4);
  assert.deepEqual(w.seen.eip3009.map((s) => s.value), ["400000"]);
});

test("S5 maxAttempts counts pay() calls, the original included", async () => {
  const w = world({
    [A]: blockWith([{ url: B, hash: H }, { url: C, hash: H }, { url: D, hash: H }, { url: E, hash: H }]),
    [B]: allow(1, { verdict: "BLOCK" }),
    [C]: allow(2, { verdict: "BLOCK" }),
    [D]: allow(3),
    [E]: allow(4),
  });
  const r = await safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl, maxAttempts: 3 });
  assert.equal(r.status, "refused");
  assert.equal(r.attempts.length, 3);
  assert.ok(r.reasonCodes.includes("max_attempts"));
  assert.deepEqual(r.alternatives.map((c) => c.resourceUrl), [D, E]);
  assert.equal(w.seen.eip3009.length, 0);
});

test("S6 failed with signed=true stops, counts the amount and returns a refund request", async () => {
  const seenRefunds = [];
  const w = world({
    [A]: blockWith([{ url: B, hash: H }, { url: C, hash: H }]),
    [B]: allow(1, { amount: "30000", paid: "fail500" }),
    [C]: allow(2),
  });
  const r = await safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl, onUndelivered: (x) => { seenRefunds.push(x); } });
  assert.equal(r.status, "failed");
  assert.equal(r.attempts.at(-1).signed, true);
  assert.equal(r.attempts.length, 2);
  assert.deepEqual(w.seen.paidRequests, [B]);
  assert.equal(r.spentUsd, 0.03);
  assert.equal(r.delivery.delivered, false);
  assert.equal(r.delivery.reason, "status_not_2xx");
  assert.ok(r.refundRequest);
  assert.equal(r.refundRequest.payTo, payToOf(1));
  assert.equal(r.refundRequest.evidence.receipt, r.receipt);
  assert.match(r.refundRequest.text, /^I paid 0\.030000 USDC for https:\/\/b\.example\/v1\/q/);
  assert.doesNotMatch(r.refundRequest.text, /\bwe\b|—|;/i);
  assert.equal(seenRefunds.length, 1);
  assert.deepEqual(r.alternatives.map((c) => [c.resourceUrl, c.notPaidBecause]), [[C, "not_tried"]]);
});

for (const [name, subjectHash, rowHash, why] of [
  ["the original has no inputShapeHash", null, H, "input_shape_unknown"],
  ["the row has no inputShapeHash", H, null, "input_shape_unknown"],
  ["the server sends no inputShapeHash field at all", undefined, undefined, "input_shape_unknown"],
  ["the hashes differ", H, H2, "input_shape_differs"],
]) {
  test(`S7 ${name}: nothing is paid and the candidate is returned`, async () => {
    const w = world({ [A]: blockWith([{ url: B, hash: rowHash }], { hash: subjectHash }), [B]: allow(1, { hash: rowHash }) });
    const r = await safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl });
    assert.equal(r.status, "refused");
    assert.equal(r.attempts.length, 1);
    assert.equal(w.seen.eip3009.length, 0);
    assert.deepEqual(r.alternatives.map((c) => [c.resourceUrl, c.notPaidBecause]), [[B, why]]);
  });
}

test("S8 a row on another network is returned, not paid", async () => {
  const w = world({ [A]: blockWith([{ url: B, hash: H, network: "eip155:42161" }]), [B]: allow(1) });
  const r = await safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl });
  assert.equal(r.status, "refused");
  assert.deepEqual(r.alternatives.map((c) => c.notPaidBecause), ["network_differs"]);
  assert.equal(w.seen.eip3009.length, 0);
});

test("S9 the alternative's own decision has another input shape: refused before signing, next one tried", async () => {
  const w = world({
    [A]: blockWith([{ url: B, hash: H }, { url: C, hash: H }]),
    [B]: allow(1, { hash: H2 }),
    [C]: allow(2),
  });
  const r = await safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl });
  assert.equal(r.status, "paid");
  assert.deepEqual(r.attempts.map((a) => a.outcome), ["refused", "input_shape_changed", "paid"]);
  assert.deepEqual(w.seen.paidRequests, [C]);
});

for (const [name, verdict, opts] of [
  ["vet402 answers 500", "DEGRADED", {}],
  ["vet402 answers a body that is not JSON", "GARBLED", {}],
  ["vet402 is slower than checkTimeoutMs", "SLOW", { checkTimeoutMs: 50 }],
  ["vet402 marks its decision degraded", "ALLOW", {}, true],
]) {
  test(`S10 degraded on the original: ${name}`, async () => {
    const w = world({ [A]: { verdict, amount: "10000", payTo: payToOf(0), hash: H, decisionDegraded: verdict === "ALLOW", alternatives: [{ url: B, hash: H }] }, [B]: allow(1) });
    const r = await safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl, ...opts });
    assert.equal(r.status, "degraded");
    assert.equal(r.attempts.length, 1);
    assert.equal(r.attempts[0].outcome, "degraded");
    assert.equal(w.seen.eip3009.length, 0);
    assert.equal(r.response, null);
  });
}

test("S11 degraded on an alternative stops by default, onDegraded: next moves on", async () => {
  const mk = () => world({
    [A]: blockWith([{ url: B, hash: H }, { url: C, hash: H }]),
    [B]: allow(1, { verdict: "DEGRADED" }),
    [C]: allow(2),
  });
  const w = mk();
  const r = await safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl });
  assert.equal(r.status, "degraded");
  assert.equal(w.seen.eip3009.length, 0);
  assert.deepEqual(r.alternatives.map((c) => c.resourceUrl), [C]);
  const w2 = mk();
  const r2 = await safePay(A, undefined, { account: w2.signer, fetch: w2.fetchImpl, onDegraded: "next" });
  assert.equal(r2.status, "paid");
  assert.equal(r2.finalUrl, C);
});

test("S12 fallback off: one attempt, alternatives returned untried", async () => {
  const w = world({ [A]: blockWith([{ url: B, hash: H }]), [B]: allow(1) });
  const r = await safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl, fallback: "off" });
  assert.equal(r.status, "refused");
  assert.equal(r.attempts.length, 1);
  assert.deepEqual(r.alternatives.map((c) => c.notPaidBecause), ["not_tried"]);
});

test("S13 vet402 requests name `vet402-sdk/<v> safePay`, seller requests carry no SDK name", async () => {
  assert.equal(SDK_SAFEPAY_USER_AGENT, `${SDK_USER_AGENT} safePay`);
  const w = world({ [A]: blockWith([{ url: B, hash: H }]), [B]: allow(1) });
  await safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl });
  assert.ok(w.seen.api.length >= 4);
  for (const call of w.seen.api) assert.equal(call.ua, SDK_SAFEPAY_USER_AGENT);
  for (const call of w.seen.seller) assert.equal(call.ua, null);
  // pay() keeps the plain name.
  const p = world({ [A]: allow(0) });
  await pay(A, undefined, { account: p.signer, fetch: p.fetchImpl });
  for (const call of p.seen.api) assert.equal(call.ua, SDK_USER_AGENT);
});

test("S14 delivery: a paid answer with the wrong type or no body is not delivered and gets a refund request", async () => {
  for (const [paid, reason] of [["wrongType", "content_type_mismatch"], ["empty", "empty_body"]]) {
    const w = world({ [A]: allow(0, { paid }) });
    const r = await safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl });
    assert.equal(r.status, "paid");
    assert.equal(r.delivery.delivered, false);
    assert.equal(r.delivery.reason, reason);
    assert.equal(r.refundRequest.reason, reason);
    assert.equal(r.receipt.message.delivered, false);
  }
});

test("S15 delivery: a declared output schema is checked", async () => {
  const schema = { type: "object", required: ["answer"], properties: { answer: { type: "integer" } } };
  const ok = world({ [A]: allow(0, { outputSchema: schema }) });
  const r = await safePay(A, undefined, { account: ok.signer, fetch: ok.fetchImpl });
  assert.deepEqual(r.delivery, { delivered: true, shapeMatches: true, reason: "ok" });
  const bad = world({ [A]: allow(0, { outputSchema: schema, body: '{"answer":"no"}' }) });
  const r2 = await safePay(A, undefined, { account: bad.signer, fetch: bad.fetchImpl });
  assert.deepEqual(r2.delivery, { delivered: true, shapeMatches: false, reason: "shape_mismatch:$.answer" });
  assert.equal(r2.refundRequest, null);
});

test("S16 a free answer is returned with no receipt", async () => {
  const w = world({ [A]: { ...allow(0), free: true } });
  const r = await safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl });
  assert.equal(r.status, "no_payment_required");
  assert.equal(r.receipt, null);
  assert.equal(r.delivery.delivered, true);
  assert.equal(r.spentUsd, 0);
});

test("S17 receiptStore appends one JSONL line per signed payment", async () => {
  const dir = mkdtempSync(join(tmpdir(), "safepay-"));
  try {
    const store = join(dir, "sub", "receipts.jsonl");
    const w = world({ [A]: allow(0) });
    const r = await safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl, receiptStore: store });
    const lines = readFileSync(store, "utf8").trim().split("\n");
    assert.equal(lines.length, 1);
    assert.deepEqual(JSON.parse(lines[0]), JSON.parse(JSON.stringify(r.receipt)));
    assert.equal(r.receiptStoreError, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("S18 wrapFetchWithSafePay: same call shape as fetch, throws SafePayError with the result when nothing arrived", async () => {
  const w = world({ [A]: blockWith([{ url: B, hash: H }]), [B]: allow(1) });
  const results = [];
  const f = wrapFetchWithSafePay(w.fetchImpl, w.signer, { onResult: (x) => results.push(x) });
  const res = await f(new Request(A));
  assert.deepEqual(await res.json(), { answer: 42 });
  assert.equal(results[0].finalUrl, B);
  const w2 = world({ [A]: blockWith([]) });
  const f2 = wrapFetchWithSafePay(w2.fetchImpl, w2.signer);
  await assert.rejects(f2(A), (err) => err instanceof SafePayError && err.result.status === "refused");
});

test("S19 options are checked before anything is fetched", async () => {
  const w = world({ [A]: allow(0) });
  await assert.rejects(safePay("http://a.example/", undefined, { account: w.signer, fetch: w.fetchImpl }), /invalid_url/);
  await assert.rejects(safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl, maxUsd: 0 }), /invalid_max_usd/);
  await assert.rejects(safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl, maxAttempts: 0 }), /invalid_max_attempts/);
  await assert.rejects(safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl, fallback: "any" }), /invalid_fallback/);
  await assert.rejects(safePay(A, undefined, { fetch: w.fetchImpl }), /invalid_payer/);
  assert.equal(w.seen.seller.length + w.seen.api.length, 0);
});
