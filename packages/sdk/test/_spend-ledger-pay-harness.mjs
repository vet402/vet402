/** Shared stubs for spend-ledger + payOrRefuse integration tests. */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createFileSpendLedger } from "../dist/file-spend-ledger.js";
import { decisionFreshness, defaultVerifiedTerms, withAutoResolve } from "./_pay-or-refuse-harness.mjs";

export const RESOURCE = "https://ledger-pay.test/api/resource";
export const PAYEE = `0x${"cc".repeat(20)}`;
export const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const RESOURCE_ID = "d".repeat(64);
export const PAYER_ADDR = `0x${"dd".repeat(20)}`;

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64");

export const okAccept = {
  scheme: "exact",
  network: "eip155:8453",
  asset: USDC,
  amount: "60000",
  payTo: PAYEE,
  maxTimeoutSeconds: 3600,
  extra: { name: "USD Coin", version: "2", assetTransferMethod: "eip3009" },
};

export function rulesFile(dir, maxPerDayUsd) {
  const p = join(dir, "spend-rules.json");
  writeFileSync(p, JSON.stringify({ version: 1, rules: { maxPerDayUsd, requireAllow: false } }), { mode: 0o600 });
  return p;
}

export function createTestSpendLedger(dir, maxPerDayUsd = 10, extra = {}) {
  const rulesPath = Object.hasOwn(extra, "rulesPath") ? extra.rulesPath : rulesFile(dir, maxPerDayUsd);
  const { rulesPath: _drop, ...rest } = extra;
  return createFileSpendLedger({ dir, rulesPath, ...rest });
}

export function countedEvmAccount(signs = []) {
  return {
    address: PAYER_ADDR,
    signTypedData: async (typed) => {
      signs.push(String(typed.message.nonce));
      return "0x" + "ab".repeat(65);
    },
  };
}

export function paidPolicy() {
  return { evidence: { minL1Deliveries: 1, source: "vet402" } };
}

export function allowDecision(payTo = PAYEE, amount = "60000", asset = USDC, network = "eip155:8453", scheme = "exact") {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      subject: { type: "resource", id: RESOURCE_ID },
      role: "payer",
      recommendation: "ALLOW",
      reason_codes: ["l0_pass", "l1_delivered"],
      facts: { l0: { status: "pass" }, l1: { n_delivered: 3, n_attempts: 3 }, l2: { status: "undeclared" } },
      evidence: [{ level: "L1", source: "vet402", purchase_id: "eip155:8453:0xabc", url: "https://vet402.com/observatory/e/x" }],
      degraded: false,
      policy: "allow_only",
      rules_version: "2026-09-02.1",
      ...decisionFreshness(),
      verified_terms: defaultVerifiedTerms(payTo, amount, asset, network, scheme),
    }),
    headers: new Map(),
  };
}

/** Fetch that serves vet402 ALLOW, 402 wall, and paid 200. Optional RPC stub via `rpcHandler`. */
export function payFetch(stub = {}) {
  const paidHeaders = [];
  const rpcCalls = [];
  const fetch = withAutoResolve(async (url, init = {}) => {
    const u = String(url);
    if (u.includes("/resolve")) {
      return { ok: true, status: 200, json: async () => ({ resource: { resource_id: RESOURCE_ID } }), headers: new Map() };
    }
    if (u.includes("/decision")) return stub.decision ?? allowDecision();
    if (u.includes("/payments/x402")) return { ok: true, status: 200, json: async () => ({ ok: true }), headers: new Map() };
    if (stub.rpcUrl && u.startsWith(stub.rpcUrl)) {
      rpcCalls.push({ url: u, body: init.body });
      if (stub.rpcHandler) return stub.rpcHandler(url, init);
      return {
        ok: true,
        status: 200,
        json: async () => ({ jsonrpc: "2.0", id: 1, result: "0x0" }),
        headers: new Map(),
      };
    }
    const headers = init.headers ?? {};
    const paid = headers["PAYMENT-SIGNATURE"] ?? headers["payment-signature"];
    if (!paid) {
      return {
        ok: false,
        status: 402,
        json: async () => ({}),
        headers: new Map([
          ["payment-required", b64({ x402Version: 2, resource: { url: RESOURCE }, accepts: [stub.accept ?? okAccept] })],
        ]),
      };
    }
    paidHeaders.push(1);
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
      headers: new Map([
        [
          "payment-response",
          b64({
            success: true,
            transaction: stub.txHash ?? "0x" + "11".repeat(32),
            network: "eip155:8453",
            payer: PAYER_ADDR,
          }),
        ],
      ]),
    };
  });
  return { fetch, paidHeaders, rpcCalls };
}

export function requestKeySalt(label) {
  return createHash("sha256").update(String(label)).digest("hex");
}