// payOrRefuse with a file journal: fetch throws after the wallet signs; retries sign nothing (same process and restart).
import "./_fresh-guard.mjs";
import { resetPaymentGuardForTests } from "../dist/payment-guard.js";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { payOrRefuse, createFilePaymentJournal } from "../dist/index.js";
import { decisionFreshness, defaultVerifiedTerms, withAutoResolve } from "./_pay-or-refuse-harness.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const RESOURCE = "https://kronossignals.com/api/v1/price/btc";
const PAYEE = "0x36038e1d712c5e39f35952164ec58ec2b96caee7";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const RESOURCE_ID = "ab".repeat(32);
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64");
const okAccept = { scheme: "exact", network: "eip155:8453", asset: USDC, amount: "20000", payTo: PAYEE, maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2", assetTransferMethod: "eip3009" } };
const paidPolicy = { evidence: { minL1Deliveries: 3, source: "vet402" } };
const base = { payee: PAYEE, resource: RESOURCE, amountUsd: 0.02 };

function killingFetch(signed) {
  return withAutoResolve(async (url, init = {}) => {
    const u = String(url);
    if (u.includes("/resolve")) return { ok: true, status: 200, json: async () => ({ resource: { resource_id: RESOURCE_ID } }), headers: new Map() };
    if (u.includes("/decision")) {
      return {
        ok: true, status: 200,
        json: async () => ({
          subject: { type: "resource", id: "a".repeat(64) },
          role: "payer",
          recommendation: "ALLOW",
          reason_codes: ["l0_pass", "l1_delivered"],
          facts: { l0: { status: "pass" }, l1: { n_delivered: 3, n_attempts: 3 }, l2: { status: "undeclared" } },
          evidence: [{ level: "L1", source: "vet402", purchase_id: "eip155:8453:0xabc", url: "https://vet402.com/observatory/e/x" }],
          degraded: false,
          policy: "allow_only",
          rules_version: "2026-09-02.1",
          ...decisionFreshness(),
          verified_terms: defaultVerifiedTerms(PAYEE, "20000", USDC),
        }),
        headers: new Map(),
      };
    }
    if (u.includes("payments/x402")) return { ok: true, status: 200, json: async () => ({ ok: true }), headers: new Map() };
    const headers = init.headers ?? {};
    const paid = headers["PAYMENT-SIGNATURE"] ?? headers["payment-signature"];
    if (!paid) {
      return {
        ok: false, status: 402,
        json: async () => ({}),
        headers: new Map([["payment-required", b64({ x402Version: 2, resource: { url: RESOURCE }, accepts: [okAccept] })]]),
      };
    }
    return { ok: true, status: 200, json: async () => ({}), get headers() { throw new Error("response headers unreadable"); } };
  });
}

const dirs = [];
test.after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

test("payOrRefuse with journal: fetch after sign does not sign again in-process or in a new process", async () => {
  const journalDir = mkdtempSync(join(tmpdir(), "pjfk-"));
  dirs.push(journalDir);
  const journal = createFilePaymentJournal(journalDir);
  const signed = [];
  const account = {
    address: "0xDB62BD202914609830fA656F87996b91be3Aa673",
    signTypedData: async (typedData) => { signed.push(String(typedData.message.nonce)); return "0xsig"; },
  };
  const fetchFn = killingFetch(signed);
  const first = await payOrRefuse({
    ...base,
    account,
    fetch: fetchFn,
    policy: paidPolicy,
    paymentJournal: journal,
    idempotencyKey: "job-fetch-kill",
  });
  assert.equal(first.signed, true);
  assert.equal(signed.length, 1);
  assert.equal(first.paymentState, "may_have_paid");
  const again = await payOrRefuse({
    ...base,
    account,
    fetch: fetchFn,
    policy: paidPolicy,
    paymentJournal: journal,
    idempotencyKey: "job-fetch-kill",
  });
  assert.equal(again.paymentState, "may_have_paid");
  assert.equal(signed.length, 1);

  resetPaymentGuardForTests();
  const child = join(here, "_pay-journal-fetch-child.mjs");
  const r = spawnSync(process.execPath, [child], {
    env: { ...process.env, JOURNAL_DIR: journalDir },
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /signs=0/);
});