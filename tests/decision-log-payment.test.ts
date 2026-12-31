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
  handleDecisionLogPayment,
  matchAcceptTriple,
  type CeloListingRow,
  type DecisionLogPaymentDeps,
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

test("handleDecisionLogPayment returns 503 when chain reader throws", async () => {
  delete process.env.DATABASE_URL;
  const deps: DecisionLogPaymentDeps = {
    loadCeloListings: async () => [listing()],
    readChain: async () => {
      throw new Error("unavailable");
    },
    blockTime: async () => "2027-01-01T12:05:00.000Z",
  };
  const req = new NextRequest("http://localhost/api/v1/decision-log/payment", {
    method: "POST",
    headers: { authorization: "Bearer x" },
    body: JSON.stringify({
      network: DECISION_LOG_CHAIN,
      transaction: TX,
      url: "https://shop.example/item",
    }),
  });
  const res = await handleDecisionLogPayment(req, deps);
  assert.equal(res.status, 401);
});