// sdk-0151 row 5: ceiling comparison stays correct past Number.MAX_SAFE_INTEGER.
import "./_fresh-guard.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { payOrRefuse } from "../dist/index.js";
import { allowlistFetch, decisionFreshness, defaultVerifiedTerms } from "./_pay-or-refuse-harness.mjs";

const PAYEE = "0x36038e1d712c5e39f35952164ec58ec2b96caee7";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const RESOURCE = "https://kronossignals.com/api/v1/price/btc";
const DECISION = "/decision";
const b64 = (o) => btoa(JSON.stringify(o));
const paidPolicy = (maxPerTxUsd) => ({ maxPerTxUsd, evidence: { minL1Deliveries: 3, source: "vet402" } });

async function attempt(amount, capUsd, quotedUsd = capUsd) {
  const accept = {
    scheme: "exact",
    network: "eip155:8453",
    amount,
    asset: USDC,
    payTo: PAYEE,
    extra: { assetTransferMethod: "eip3009" },
  };
  const w = { signAccesses: () => [] };
  w.account = {
    address: "0xDB62BD202914609830fA656F87996b91be3Aa673",
    signTypedData: async () => "0xsig",
  };
  const f = allowlistFetch([DECISION, "kronos"], {
    [DECISION]: {
      status: 200,
      body: {
        subject: { type: "resource", id: "a".repeat(64) },
        role: "payer",
        recommendation: "ALLOW",
        reason_codes: ["l0_pass", "l1_delivered"],
        facts: { l0: { status: "pass" }, l1: { n_delivered: 3, n_attempts: 3, n_inconclusive: 0 }, l2: { status: "undeclared" } },
        evidence: [{ level: "L1", source: "vet402", purchase_id: "eip155:8453:0xabc", url: "https://vet402.com/observatory/e/x" }],
        degraded: false,
        policy: "allow_only",
        rules_version: "2026-09-02.1",
        verified_terms: defaultVerifiedTerms(PAYEE, amount),
        ...decisionFreshness(),
      },
    },
    kronos: {
      status: 402,
      body: {},
      headers: { "payment-required": b64({ x402Version: 2, accepts: [accept] }) },
    },
  });
  const r = await payOrRefuse({
    payee: PAYEE,
    resource: RESOURCE,
    amountUsd: quotedUsd,
    fetch: f.fetch,
    account: w.account,
    policy: paidPolicy(capUsd),
  });
  return r;
}

test("price_above_ceiling when micros string is above 2^53 and over the cap", async () => {
  const r = await attempt("9007199254740993", 9007199254.740991);
  assert.equal(r.signed, false);
  assert.ok(r.decision.reason_codes.includes("price_above_ceiling"), r.decision.reason_codes.join(","));
});

test("a cap between two micros never admits the higher one", async () => {
  const r = await attempt("20001", 0.0200006, 0.02);
  assert.equal(r.signed, false);
  assert.ok(r.decision.reason_codes.includes("price_above_ceiling"), r.decision.reason_codes.join(","));
});

test("a price equal to the cap is not above it, also when the cap has float error", async () => {
  for (const [amount, cap] of [["2010000", 2.01], ["1100000", 1.1], ["70000", 0.07]]) {
    const r = await attempt(amount, cap);
    assert.ok(!r.decision.reason_codes.includes("price_above_ceiling"), `${amount} ${cap} ${r.decision.reason_codes.join(",")}`);
  }
});

test("one micro over a cap at the safe integer edge is price_above_ceiling", async () => {
  const r = await attempt("9007199254740992", 9007199254.740991);
  assert.equal(r.signed, false);
  assert.ok(r.decision.reason_codes.includes("price_above_ceiling"), r.decision.reason_codes.join(","));
});

test("a very large cap still pays a small price", async () => {
  const r = await attempt("20000", 1e12, 0.02);
  assert.ok(!r.decision.reason_codes.includes("price_above_ceiling"), r.decision.reason_codes.join(","));
});
