import { payOrRefuse, createFilePaymentJournal } from "../dist/index.js";
import { decisionFreshness, defaultVerifiedTerms, withAutoResolve } from "./_pay-or-refuse-harness.mjs";

const args = JSON.parse(process.argv[2]);

const RESOURCE = "https://kronossignals.com/api/v1/price/btc";
const PAYEE = "0x36038e1d712c5e39f35952164ec58ec2b96caee7";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const RESOURCE_ID = "ab".repeat(32);
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64");
const okAccept = { scheme: "exact", network: "eip155:8453", asset: USDC, amount: "20000", payTo: PAYEE, maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2", assetTransferMethod: "eip3009" } };

let signs = 0;
const account = {
  address: "0xDB62BD202914609830fA656F87996b91be3Aa673",
  signTypedData: async () => { signs += 1; return "0xsig"; },
};
const fetchFn = withAutoResolve(async (url, init = {}) => {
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
  if (u.includes("payments/x402")) return { ok: true, status: 200, json: async () => ({}), headers: new Map() };
  const paid = (init.headers ?? {})["payment-signature"];
  if (!paid) {
    return {
      ok: false, status: 402,
      json: async () => ({}),
      headers: new Map([["payment-required", b64({ x402Version: 2, resource: { url: RESOURCE }, accepts: [okAccept] })]]),
    };
  }
  return { ok: true, status: 200, json: async () => ({}), get headers() { throw new Error("unreadable"); } };
});

const journal = createFilePaymentJournal(args.JOURNAL_DIR);
const r = await payOrRefuse({
  payee: PAYEE,
  resource: RESOURCE,
  amountUsd: 0.02,
  account,
  fetch: fetchFn,
  paymentJournal: journal,
  idempotencyKey: "job-fetch-kill",
  policy: { evidence: { minL1Deliveries: 3, source: "vet402" } },
});
if (r.paymentState !== "may_have_paid" || signs !== 0) process.exit(1);
process.stdout.write(`signs=${signs}\n`);