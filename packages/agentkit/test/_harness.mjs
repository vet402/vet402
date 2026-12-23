import assert from "node:assert/strict";
import { resetPaymentGuardForTests } from "../../sdk/dist/payment-guard.js";


export const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const PAY_TO = "0x36038e1d712c5e39f35952164ec58ec2b96caee7";
export const URL_A = "https://seller.example/v1/search";
export const URL_OTHER = "https://other.example/v1/search";
export const API = "https://vet402.com/api/v1";
export const RESOURCE_ID = "a".repeat(64);
export const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64");

export const offer = (over = {}) => ({
  scheme: "exact",
  network: "eip155:8453",
  asset: USDC,
  amount: "10000",
  payTo: PAY_TO,
  maxTimeoutSeconds: 60,
  extra: { name: "USD Coin", version: "2" },
  ...over,
});

export const challenge = (accepts) =>
  new Response("{}", {
    status: 402,
    headers: { "payment-required": b64({ x402Version: 2, resource: { url: URL_A }, accepts }) },
  });

/** /decision stubs aligned with SDK freshness gates (ALLOW without scoredAt is decision_stale). */
export function decisionFreshness() {
  const now = Date.now();
  return {
    scoredAt: new Date(now).toISOString(),
    cacheExpiresAt: new Date(now + 300_000).toISOString(),
  };
}

export function verifiedTermsForAccept(acc = offer()) {
  return {
    pay_to: acc.payTo,
    asset: acc.asset,
    amount: acc.amount,
    network: acc.network,
    scheme: acc.scheme,
  };
}

export function resolveListedBody(over = {}) {
  return {
    query: { kind: "url", value: URL_A },
    resource: { resource_id: RESOURCE_ID, canonical_url: URL_A, method: "GET" },
    endpoints: [],
    ...over,
  };
}

export function resolveUnlistedBody(over = {}) {
  return {
    query: { kind: "url", value: URL_A },
    endpoints: [],
    not_found: { reason: "not_in_catalog", note: "test" },
    ...over,
  };
}

export const verdict = (recommendation, over = {}) => ({
  subject: { type: "resource", id: RESOURCE_ID },
  role: "payer",
  recommendation,
  reason_codes: ["l0_pass"],
  facts: { l0: { status: "pass" }, l1: { n_delivered: 3, n_attempts: 3 }, l2: { status: "undeclared" } },
  evidence: recommendation === "ALLOW" ? [{ level: "L1", source: "vet402" }] : [],
  degraded: false,
  policy: "allow_only",
  rules_version: "test",
  ...decisionFreshness(),
  ...(recommendation === "ALLOW" ? { verified_terms: verifiedTermsForAccept() } : {}),
  ...over,
});

export const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export function harness({
  decision = () => json(200, verdict("ALLOW")),
  resolve = () => json(200, resolveListedBody()),
  offers = () => [offer()],
  paidBody = '{"answer":42}',
} = {}) {
  // The SDK remembers signed payments for the whole process. Each harness stands for a new process.
  resetPaymentGuardForTests();
  const seen = { seller: 0, decisions: 0, signatures: 0, vet402: 0 };
  const account = {
    address: "0xDB62BD202914609830fA656F87996b91be3Aa673",
    signTypedData: async () => {
      seen.signatures += 1;
      return `0x${"ab".repeat(65)}`;
    },
  };
  const fetchImpl = async (input, init = {}) => {
    const url = String(input);
    if (url.startsWith(`${API}/`)) {
      seen.vet402 += 1;
      if (url.includes("/resolve?")) return resolve(url);
      if (url.startsWith(`${API}/resources/`)) seen.decisions += 1;
      return decision(url);
    }
    seen.seller += 1;
    const headers = new Headers(init.headers);
    if (headers.has("payment-signature")) {
      return new Response(paidBody, {
        status: 200,
        headers: {
          "payment-response": b64({
            success: true,
            transaction: `0x${"cd".repeat(32)}`,
            network: "eip155:8453",
            payer: account.address,
          }),
        },
      });
    }
    return challenge(offers());
  };
  return { seen, account, fetchImpl };
}

export function parseResult(raw) {
  if (typeof raw === "string") return JSON.parse(raw);
  return raw;
}

export function assertNoSecrets(result) {
  const text = JSON.stringify(result);
  assert.equal(text.includes("payment-signature"), false);
  assert.equal(text.includes("0xab"), false);
}