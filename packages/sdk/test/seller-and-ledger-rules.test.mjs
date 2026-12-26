// Quotes, seller URLs, delivery rates and the spend ledger: one test per rule.
import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  acknowledgeAnswerOnLedger,
  approvalHoldExpiresAtMs,
  isApprovalHoldActive,
  emptySpendLedgerFile,
  isSpendRowPending,
  recordAnswerSavedPathOnLedger,
} from "../dist/spend-ledger.js";
import { ledgerRowMatchesPaymentMark } from "../dist/payment-mark.js";
import { deliveryRateOf } from "../dist/delivery-rate.js";
import { probeSellerQuote402 } from "../dist/find-buy-quote-probe.js";
import { canonicalListingNetwork, sameAddress } from "../dist/terms-match.js";
import { assertHttpsSellerResource } from "../dist/x402-pay.js";
import { findAndPay, createFindAndPaySignatureStore } from "../dist/find-and-pay.js";
import { evaluateSpendRules } from "../dist/spend-rules.js";

const NOW = 1_700_000_000_000;

test("S2 Solana ledger ack clears answerPending by memo", () => {
  const ledger = emptySpendLedgerFile();
  ledger.rows.push({
    id: "s1",
    state: "settled",
    kind: "payment",
    at: NOW,
    updatedAt: NOW,
    amountMicros: "10000",
    network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
    testnet: false,
    payer: "p",
    payTo: "pay",
    asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    host: "h",
    resourceId: "r",
    requestKey: "k",
    named: false,
    jobKeys: [],
    evm: null,
    svm: { memo: "memo-1", messageB64: "b", lastValidBlockHeight: 1, signedSlot: 1 },
    txHash: null,
    delivered: true,
    answerPending: true,
    tool: null,
  });
  assert.equal(ledgerRowMatchesPaymentMark(ledger.rows[0], "memo-1"), true);
  const ok = acknowledgeAnswerOnLedger(ledger, "memo-1", NOW + 1);
  assert.equal(ok.ok, true);
  assert.equal(ok.ledger.rows[0].answerPending, false);
});

test("S3 a saved answer path keeps the payment held until it is acknowledged", () => {
  const ledger = emptySpendLedgerFile();
  ledger.rows.push({
    id: "s1",
    state: "settled",
    kind: "payment",
    at: NOW,
    updatedAt: NOW,
    amountMicros: "10000",
    network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
    testnet: false,
    payer: "p",
    payTo: "pay",
    asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    host: "h",
    resourceId: "r",
    requestKey: "k",
    named: false,
    jobKeys: [],
    evm: null,
    svm: { memo: "memo-1", messageB64: "b", lastValidBlockHeight: 1, signedSlot: 1 },
    txHash: null,
    delivered: true,
    answerPending: true,
    tool: null,
  });
  const saved = recordAnswerSavedPathOnLedger(ledger, "memo-1", "/tmp/answer.json", NOW + 1);
  assert.equal(saved.ok, true);
  assert.equal(saved.ledger.rows[0].answerSavedPath, "/tmp/answer.json");
  assert.equal(saved.ledger.rows[0].answerPending, true);
  assert.equal(isSpendRowPending(saved.ledger.rows[0], NOW + 2), true);
});

test("D3 deliveryRate null at trial 0 fails minDeliveryRate when rules exist", () => {
  assert.equal(deliveryRateOf({ facts: { l1: { n_delivered: 0, n_attempts: 0 } } }), null);
  const verdict = evaluateSpendRules(
    { minDeliveryRate: 0.8, maxPerTxUsd: 1 },
    { payTo: "0x" + "1".repeat(40), host: "h", resourceId: "r", amountUsd: 0.01, recommendation: "ALLOW", deliveryRate: null },
    [],
    NOW,
  );
  assert.equal(verdict.allow, false);
  assert.equal(verdict.refusedBy, "min_delivery_rate");
});

test("D4 deliveryRate with only inconclusive attempts fails minDeliveryRate", () => {
  assert.equal(deliveryRateOf({ facts: { l1: { n_delivered: 0, n_attempts: 5, n_inconclusive: 5 } } }), null);
});

test("Q1 quote probe accepts network base with exact scheme", async () => {
  const accept = {
    scheme: "exact",
    network: "base",
    amount: "10000",
    asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    payTo: "0x" + "2".repeat(40),
  };
  const b64 = Buffer.from(JSON.stringify({ accepts: [accept] })).toString("base64");
  const fetchFn = async () =>
    new Response("", {
      status: 402,
      headers: { "payment-required": b64 },
    });
  const r = await probeSellerQuote402("https://seller.example/p", fetchFn, 2000);
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.accept.network, "eip155:8453");
});

test("Q2 quote probe prefers exact over non-exact accept on Base USDC", async () => {
  const exact = {
    scheme: "exact",
    network: "eip155:8453",
    amount: "10000",
    asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    payTo: "0x" + "2".repeat(40),
  };
  const other = { ...exact, scheme: "stream", amount: "9999" };
  const b64 = Buffer.from(JSON.stringify({ accepts: [other, exact] })).toString("base64");
  const fetchFn = async () => new Response("", { status: 402, headers: { "payment-required": b64 } });
  const r = await probeSellerQuote402("https://seller.example/p", fetchFn, 2000);
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.accept.scheme, "exact");
  const only = Buffer.from(JSON.stringify({ accepts: [other] })).toString("base64");
  const none = await probeSellerQuote402("https://seller.example/p", async () => new Response("", { status: 402, headers: { "payment-required": only } }), 2000);
  assert.equal(none.ok, false);
});

test("H1 approval hold expires at server approvalExpiresAt capped at 25m", () => {
  const at = NOW;
  const row = {
    id: "h",
    state: "reserved",
    kind: "approval_hold",
    at,
    updatedAt: at,
    amountMicros: "0",
    network: "eip155:8453",
    testnet: false,
    payer: "p",
    payTo: "x",
    asset: "a",
    host: "h",
    resourceId: "r",
    requestKey: "k",
    named: false,
    jobKeys: [],
    evm: null,
    svm: null,
    txHash: null,
    delivered: null,
    tool: null,
    approvalExpiresAt: new Date(at + 15 * 60 * 1000).toISOString(),
  };
  assert.equal(isApprovalHoldActive(row, at + 16 * 60 * 1000), false);
  assert.equal(isApprovalHoldActive(row, at + 14 * 60 * 1000), true);
  assert.equal(approvalHoldExpiresAtMs(row), at + 15 * 60 * 1000);
});

test("seller URL check: one rule for https and http hosts", () => {
  for (const url of [
    "https://10.0.0.5/p", "https://172.16.0.1/p", "https://192.168.1.2/p", "https://169.254.1.1/p", "https://0.0.0.0/p",
    "https://printer.local/p", "https://api.internal/p", "https://[fd00::1]/p", "https://[fe80::1]/p", "http://10.0.0.5/p", "http://seller.example/p",
  ]) assert.throws(() => assertHttpsSellerResource(url), /invalid_url/, url);
  for (const url of [
    "https://seller.example/p", "https://8.8.8.8/p", "https://172.32.0.1/p", "https://fdic.example/p",
    "https://127.0.0.1:8443/p", "https://localhost/p", "http://localhost:3000/p", "http://127.0.0.1:3000/p",
  ]) assert.doesNotThrow(() => assertHttpsSellerResource(url), url);
});

test("Solana payee addresses are case-sensitive in sameAddress", () => {
  const a = "AbC1234567890123456789012345678901234567890";
  const b = "abc1234567890123456789012345678901234567890";
  assert.equal(sameAddress(a, b), false);
  assert.equal(sameAddress("0xAbC" + "0".repeat(37), "0xabc" + "0".repeat(37)), true);
});

test("canonicalListingNetwork maps base to eip155:8453", () => {
  assert.equal(canonicalListingNetwork("base"), "eip155:8453");
});

test("incomplete free probe body is not a complete seller answer", async () => {
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode("partial"));
      // never close -> cut
    },
  });
  const fetchFn = async () => new Response(stream, { status: 200, headers: { "content-type": "text/plain" } });
  const r = await probeSellerQuote402("https://seller.example/free", fetchFn, 50);
  assert.equal(r.ok, false);
  assert.equal(r.reason, "unreadable");
});

test("findAndPay concurrent same job: the second call stops unsigned", async () => {
  const store = createFindAndPaySignatureStore();
  let findCalls = 0;
  const A = "https://a.example/v1/q";
  const fetchFn = async (input) => {
    const url = String(input);
    if (url.includes("/api/v1/find")) {
      findCalls += 1;
      if (findCalls === 1) await new Promise((r) => setTimeout(r, 120));
      return Response.json({ alternatives: [{ url: A }] });
    }
    return new Response("ok", { status: 200 });
  };
  const account = { address: "0x" + "3".repeat(40) };
  const opts = { account, fetch: fetchFn, maxUsd: 1, signatureStore: store, checkTimeoutMs: 5000 };
  const p1 = findAndPay({ q: "same-job-concurrent" }, undefined, opts);
  await new Promise((r) => setTimeout(r, 5));
  const p2 = findAndPay({ q: "same-job-concurrent" }, undefined, opts);
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r2.status, "refused");
  assert.deepEqual(r2.reasonCodes, ["same_job_in_progress"]);
  assert.equal(r2.paymentState, "not_paid");
  assert.equal(r2.finalUrl, null);
  assert.ok(!r1.reasonCodes.includes("same_job_in_progress"));
  assert.equal(findCalls, 1, "only one find list read");
  await findAndPay({ q: "same-job-concurrent" }, undefined, opts);
  assert.equal(findCalls, 2, "the job is free again after the first call ends");
});
