// POST /api/v1/decision-log/payment — 単体（鎖は偽の読み手）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import {
  amountsMatch,
  amountFromAcceptRaw,
  blockTimeInDecisionWindow,
  classifyChainMovement,
  firstAcceptMatchField,
  normalizeDecisionLogTx,
  parseDecisionLogPaymentBody,
  resolveCeloListingsForMethod,
  celoAcceptsFromRaw,
  handleDecisionLogPayment,
  matchAcceptTriple,
  paymentWriteResponseFromResults,
  type CeloListingRow,
  type DecisionLogPaymentDeps,
  type PaymentWriteOutcomeRow,
} from "@/lib/decision-log/payment";
import { DECISION_LOG_CHAIN } from "@/lib/api/decision-log";

const TX = `0x${"ab".repeat(32)}`;
const PAY_TO = `0x${"11".repeat(20)}`;
const ASSET = `0x${"ce".repeat(20)}`;
const AMOUNT = "1000000";

function listing(overrides?: Partial<CeloListingRow>): CeloListingRow {
  return {
    method: "GET",
    canonicalUrl: "https://shop.example/item",
    accepts: [{ payTo: PAY_TO, asset: ASSET, amount: AMOUNT }],
    ...overrides,
  };
}

test("normalizeDecisionLogTx lowercases valid EVM hash", () => {
  const upper = `0x${"AB".repeat(32)}`;
  assert.equal(normalizeDecisionLogTx(upper), TX);
});

test("parseDecisionLogPaymentBody rejects non-Celo network", () => {
  const r = parseDecisionLogPaymentBody(
    JSON.stringify({ network: "eip155:8453", transaction: TX, url: "https://a.example/" }),
    { network: "eip155:8453", transaction: TX, url: "https://a.example/" },
  );
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error, "invalid_network");
});

test("parseDecisionLogPaymentBody accepts query-stripped url", () => {
  const url = "https://shop.example/x?ref=1";
  const body = { network: DECISION_LOG_CHAIN, transaction: TX, url, method: "get" };
  const r = parseDecisionLogPaymentBody(JSON.stringify(body), body);
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.body.sellerUrl, "https://shop.example/x");
    assert.equal(r.body.method, "GET");
  }
});

test("matchAcceptTriple rejects mixed accept fields", () => {
  const wrongAsset = { payTo: PAY_TO, asset: `0x${"aa".repeat(20)}`, amount: AMOUNT };
  assert.equal(matchAcceptTriple(wrongAsset, { to: PAY_TO, asset: ASSET, amount: AMOUNT }), false);
  const wrongAmt = { payTo: PAY_TO, asset: ASSET, amount: "2000000" };
  assert.equal(matchAcceptTriple(wrongAmt, { to: PAY_TO, asset: ASSET, amount: AMOUNT }), false);
});

test("amountsMatch ignores leading zeros and surrounding spaces", () => {
  assert.equal(amountsMatch(` ${AMOUNT}`, `0${AMOUNT} `), true);
  assert.equal(amountsMatch(AMOUNT, `${AMOUNT}.0`), false);
});

test("firstAcceptMatchField order pay_to then asset then amount", () => {
  const accepts = [
    { payTo: `0x${"22".repeat(20)}`, asset: ASSET, amount: AMOUNT },
    { payTo: PAY_TO, asset: `0x${"aa".repeat(20)}`, amount: AMOUNT },
  ];
  const pay = { to: PAY_TO, asset: ASSET, amount: "999" };
  const m = firstAcceptMatchField(accepts, pay);
  assert.equal(m.ok, false);
  if (!m.ok) assert.equal(m.field, "asset");
  const m2 = firstAcceptMatchField([{ payTo: PAY_TO, asset: ASSET, amount: "1000001" }], pay);
  assert.equal(m2.ok, false);
  if (!m2.ok) assert.equal(m2.field, "amount");
});

test("classifyChainMovement maps failed to 422 status", () => {
  const r = classifyChainMovement({
    state: "failed",
    block: "1",
    from: null,
    to: PAY_TO,
    asset: ASSET,
    amount: AMOUNT,
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.field, "status");
});

test("classifyChainMovement maps ambiguous to 422 ambiguous", () => {
  const r = classifyChainMovement({
    state: "confirmed",
    block: "1",
    from: null,
    to: PAY_TO,
    asset: ASSET,
    amount: AMOUNT,
    ambiguous: true,
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.field, "ambiguous");
});

test("classifyChainMovement maps not_found to 503", () => {
  const r = classifyChainMovement({
    state: "not_found",
    block: null,
    from: null,
    to: null,
    asset: null,
    amount: null,
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.status, 503);
});

test("resolveCeloListingsForMethod requires method when two Celo rows", () => {
  const a = listing({ method: "GET" });
  const b = listing({ method: "POST" });
  const r = resolveCeloListingsForMethod([a, b], undefined);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error, "invalid_method");
});

test("blockTimeInDecisionWindow is inclusive on 24h edge", () => {
  const decided = new Date("2027-01-01T12:00:00.000Z");
  const at24h = new Date(decided.getTime() + 24 * 60 * 60 * 1000).toISOString();
  assert.equal(blockTimeInDecisionWindow(decided, at24h), true);
  const past = new Date(decided.getTime() + 24 * 60 * 60 * 1000 + 1000).toISOString();
  assert.equal(blockTimeInDecisionWindow(decided, past), false);
});

test("amountFromAcceptRaw requires string amount", () => {
  assert.equal(amountFromAcceptRaw({ amount: " 1000 " }), " 1000 ");
  assert.equal(amountFromAcceptRaw({ amount: 1 }), null);
});

test("paymentWriteResponseFromResults maps consent loss to 403", () => {
  const body = {
    network: DECISION_LOG_CHAIN,
    transaction: TX,
    txLower: TX,
    sellerUrl: "https://shop.example/item",
  };
  const outcome: PaymentWriteOutcomeRow = {
    consent_count: 0,
    existing_decided_at: null,
    existing_same: null,
    window_filled: 0,
    window_open: 0,
    window_any: 0,
    window_pay_match: 0,
  };
  const res = paymentWriteResponseFromResults(body, [], outcome);
  assert.equal(res.status, 403);
});

test("paymentWriteResponseFromResults maps idempotent existing row to 200", () => {
  const body = {
    network: DECISION_LOG_CHAIN,
    transaction: TX,
    txLower: TX,
    sellerUrl: "https://shop.example/item",
  };
  const outcome: PaymentWriteOutcomeRow = {
    consent_count: 1,
    existing_decided_at: "2027-01-01T12:00:00.000Z",
    existing_same: 1,
    window_filled: 0,
    window_open: 0,
    window_any: 0,
    window_pay_match: 0,
  };
  const res = paymentWriteResponseFromResults(body, [], outcome);
  assert.equal(res.status, 200);
});

const writeBody = {
  network: DECISION_LOG_CHAIN,
  transaction: TX,
  txLower: TX,
  sellerUrl: "https://shop.example/item",
};

function writeOutcome(overrides: Partial<PaymentWriteOutcomeRow>): PaymentWriteOutcomeRow {
  return {
    consent_count: 1,
    existing_decided_at: null,
    existing_same: null,
    window_filled: 0,
    window_open: 0,
    window_any: 0,
    window_pay_match: 0,
    ...overrides,
  };
}

test("paymentWriteResponseFromResults 404 when no rows in window", () => {
  const res = paymentWriteResponseFromResults(writeBody, [], writeOutcome({}));
  assert.equal(res.status, 404);
});

test("paymentWriteResponseFromResults 422 pay_to when window has only mismatched pay_to", async () => {
  const res = paymentWriteResponseFromResults(
    writeBody,
    [],
    writeOutcome({ window_any: 2, window_pay_match: 0, window_open: 0, window_filled: 0 }),
  );
  assert.equal(res.status, 422);
  assert.equal((await res.json()).field, "pay_to");
});

test("paymentWriteResponseFromResults 409 decision_already_recorded when window filled", async () => {
  const res = paymentWriteResponseFromResults(
    writeBody,
    [],
    writeOutcome({ window_any: 1, window_filled: 1, window_open: 0, window_pay_match: 1 }),
  );
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, "decision_already_recorded");
});

test("paymentWriteResponseFromResults 503 when open rows remain after failed update", async () => {
  const res = paymentWriteResponseFromResults(
    writeBody,
    [],
    writeOutcome({ window_any: 1, window_open: 1, window_pay_match: 1 }),
  );
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error, "temporarily_unavailable");
  assert.equal(res.headers.get("retry-after"), "30");
});

test("paymentWriteResponseFromResults 409 transaction_already_used for other holder", async () => {
  const res = paymentWriteResponseFromResults(
    writeBody,
    [],
    writeOutcome({
      existing_decided_at: "2027-01-01T12:00:00.000Z",
      existing_same: 0,
    }),
  );
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, "transaction_already_used");
});

test("paymentWriteResponseFromResults 200 when update returned row", () => {
  const res = paymentWriteResponseFromResults(
    writeBody,
    [{ decided_at: "2027-01-01T12:00:00.000Z" }],
    writeOutcome({}),
  );
  assert.equal(res.status, 200);
});

test("parseDecisionLogPaymentBody rejects oversize body", () => {
  const huge = "x".repeat(2100);
  const r = parseDecisionLogPaymentBody(huge, {});
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error, "invalid_body");
});

test("classifyChainMovement maps recipientUndecided to ambiguous field", () => {
  const r = classifyChainMovement({
    state: "confirmed",
    block: "1",
    from: null,
    to: PAY_TO,
    asset: ASSET,
    amount: AMOUNT,
    recipientUndecided: true,
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.field, "ambiguous");
});

test("parseDecisionLogPaymentBody 400 messages tell caller to send the same transaction again", () => {
  const cases: Array<{ raw: string; value: unknown; error: string }> = [
    {
      raw: JSON.stringify({ network: "eip155:8453", transaction: TX, url: "https://shop.example/item" }),
      value: { network: "eip155:8453", transaction: TX, url: "https://shop.example/item" },
      error: "invalid_network",
    },
    {
      raw: JSON.stringify({ network: DECISION_LOG_CHAIN, transaction: "0xab", url: "https://shop.example/item" }),
      value: { network: DECISION_LOG_CHAIN, transaction: "0xab", url: "https://shop.example/item" },
      error: "invalid_transaction",
    },
    {
      raw: JSON.stringify({ network: DECISION_LOG_CHAIN, transaction: TX, url: "not a url" }),
      value: { network: DECISION_LOG_CHAIN, transaction: TX, url: "not a url" },
      error: "invalid_url",
    },
    { raw: "{", value: null, error: "invalid_body" },
  ];
  for (const c of cases) {
    const r = parseDecisionLogPaymentBody(c.raw, c.value);
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.equal(r.error, c.error);
      assert.match(r.message, /same transaction again/i);
    }
  }
});

test("celoAcceptsFromRaw drops accept without asset", () => {
  const row = celoAcceptsFromRaw(
    [{ amount: AMOUNT, payTo: PAY_TO, network: DECISION_LOG_CHAIN }],
    "GET",
    "https://shop.example/item",
  );
  assert.equal(row, null);
});

test("firstAcceptMatchField rejects accept with null asset", () => {
  const m = firstAcceptMatchField(
    [{ payTo: PAY_TO, asset: null, amount: AMOUNT }],
    { to: PAY_TO, asset: ASSET, amount: AMOUNT },
  );
  assert.equal(m.ok, false);
  if (!m.ok) assert.equal(m.field, "asset");
});

test("firstAcceptMatchField accepts mixed-case asset addresses", () => {
  const upper = ASSET.toUpperCase();
  const m = firstAcceptMatchField(
    [{ payTo: PAY_TO, asset: upper, amount: AMOUNT }],
    { to: PAY_TO, asset: ASSET, amount: AMOUNT },
  );
  assert.equal(m.ok, true);
});

test("firstAcceptMatchField rejects amount from one accept and asset from another", () => {
  const accepts = [
    { payTo: PAY_TO, asset: ASSET, amount: "2000000" },
    { payTo: PAY_TO, asset: `0x${"aa".repeat(20)}`, amount: AMOUNT },
  ];
  const m = firstAcceptMatchField(accepts, { to: PAY_TO, asset: ASSET, amount: AMOUNT });
  assert.equal(m.ok, false);
  if (!m.ok) assert.equal(m.field, "amount");
});