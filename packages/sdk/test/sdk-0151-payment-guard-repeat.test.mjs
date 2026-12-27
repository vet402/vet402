// sdk-0151 row 4: allowRepeatPayment does not bypass unreadable chain via local clock.
import "./_fresh-guard.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { payOrRefuse, createFilePaymentJournal } from "../dist/index.js";
import { resetPaymentGuardForTests } from "../dist/payment-guard.js";
import { allowlistFetch, decisionFreshness, defaultVerifiedTerms } from "./_pay-or-refuse-harness.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const PAYEE = "0x36038e1d712c5e39f35952164ec58ec2b96caee7";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const RESOURCE = "https://kronossignals.com/api/v1/price/btc";
const DECISION = "/decision";
const b64 = (o) => btoa(JSON.stringify(o));
const accept = { scheme: "exact", network: "eip155:8453", amount: "20000", asset: USDC, payTo: PAYEE, extra: { assetTransferMethod: "eip3009" } };
const paidPolicy = { maxPerTxUsd: 1, evidence: { minL1Deliveries: 3, source: "vet402" } };
const base = { payee: PAYEE, resource: RESOURCE, amountUsd: 0.02 };

test("allowRepeatPayment with rpcUrl null after a signed attempt stays pending", async () => {
  resetPaymentGuardForTests();
  const dir = mkdtempSync(join(tmpdir(), "sdk0151-j-"));
  const journal = createFilePaymentJournal(dir);
  const idem = "sdk0151-unread-chain";
  let signs = 0;
  const account = {
    address: "0xDB62BD202914609830fA656F87996b91be3Aa673",
    signTypedData: async () => {
      signs += 1;
      return `0x${"ab".repeat(65)}`;
    },
  };
  const kronos = (url, init) => {
    const h = init?.headers ?? {};
    if (!(h["PAYMENT-SIGNATURE"] ?? h["payment-signature"])) {
      return { status: 402, body: {}, headers: { "payment-required": b64({ x402Version: 2, accepts: [accept] }) } };
    }
    return { status: 500, body: { error: "no receipt" }, headers: {} };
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
        verified_terms: defaultVerifiedTerms(PAYEE),
        ...decisionFreshness(),
      },
    },
    kronos,
  });
  await payOrRefuse({
    ...base,
    fetch: f.fetch,
    account,
    policy: paidPolicy,
    idempotencyKey: idem,
    paymentJournal: journal,
    rpcUrl: "http://127.0.0.1:1",
    chainCheckMs: 0,
  });
  assert.equal(signs, 1);

  const again = await payOrRefuse({
    ...base,
    fetch: f.fetch,
    account,
    policy: paidPolicy,
    idempotencyKey: idem,
    paymentJournal: journal,
    allowRepeatPayment: true,
    rpcUrl: null,
    chainCheckMs: 0,
  });
  assert.equal(again.signed, false);
  assert.ok(again.decision.reason_codes.includes("previous_payment_pending"), again.decision.reason_codes.join(","));
  assert.equal(signs, 1);
  rmSync(dir, { recursive: true, force: true });
});