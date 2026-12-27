// adversary-1 / payaudit-08: verified_terms と facts.payees を 402 の accept と照合する。
import test from "node:test";
import assert from "node:assert/strict";
import { pay, payOrRefuse } from "../dist/index.js";
import { matchDeclaredPayTerms } from "../dist/terms-match.js";

const GOOD = "0x1111111111111111111111111111111111111111";
const EVIL = "0x2222222222222222222222222222222222222222";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const RESOURCE = "https://good-seller.example/api/data";
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64");

const decisionBody = (terms, payees) => ({
  recommendation: "ALLOW",
  reason_codes: ["l0_pass", "l1_delivered"],
  degraded: false,
  facts: payees ? { payees } : {},
  evidence: [],
  rules_version: "stub",
  scoredAt: new Date().toISOString(),
  cacheExpiresAt: new Date(Date.now() + 300_000).toISOString(),
  verified_terms: terms,
});

const challenge = (payTo, amount, extraAccepts = []) =>
  b64({
    x402Version: 2,
    accepts: [
      ...extraAccepts,
      { scheme: "exact", network: "eip155:8453", amount, asset: USDC, payTo, maxTimeoutSeconds: 60 },
    ],
  });

function stubFetch(terms, payTo, amount, extra = []) {
  const termsDecision = decisionBody(terms);
  return async (input, init = {}) => {
    const url = input instanceof Request ? input.url : String(input);
    const headers = new Headers(init.headers);
    const paid = headers.has("payment-signature") || headers.has("x-payment");
    if (url.includes("/resolve")) {
      return new Response(JSON.stringify({ resource: { resource_id: "a".repeat(64) } }), { status: 200 });
    }
    if (url.includes("/decision")) return new Response(JSON.stringify(termsDecision), { status: 200 });
    if (url.includes("/payments/x402")) return new Response("{}");
    if (url === RESOURCE && !paid) {
      return new Response(null, { status: 402, headers: { "payment-required": challenge(payTo, amount, extra) } });
    }
    if (url === RESOURCE && paid) {
      return new Response("{}", {
        status: 200,
        headers: {
          "payment-response": b64({
            success: true,
            transaction: "0x" + "ab".repeat(32),
            network: "eip155:8453",
          }),
        },
      });
    }
    return new Response("{}", { status: 500 });
  };
}

const account = {
  address: "0x3333333333333333333333333333333333333333",
  signTypedData: async () => "0x" + "00".repeat(65),
};

const TERMS = {
  purchase_id: "p1",
  pay_to: GOOD,
  asset: USDC,
  amount: "10000",
  decimals: 6,
  network: "eip155:8453",
  scheme: "exact",
  protocol: "x402",
  verified_at: "2026-11-19T00:00:00Z",
};

test("V1 payee mismatch: verified_terms.pay_to と違う payTo → refused・署名0", async () => {
  const signed = [];
  const acc = {
    ...account,
    signTypedData: async (td) => {
      signed.push(td.message.to);
      return "0x" + "00".repeat(65);
    },
  };
  const r = await pay(RESOURCE, undefined, { account: acc, fetch: stubFetch(TERMS, EVIL, "1000000") });
  assert.equal(r.status, "refused");
  assert.equal(signed.length, 0);
  assert.ok(r.reasonCodes.includes("payee_mismatch"));
});

test("V2 price above declared: 額超過 → refused・署名0", async () => {
  const signed = [];
  const acc = { ...account, signTypedData: async () => (signed.push(1), "0x" + "00".repeat(65)) };
  const r = await payOrRefuse({
    payee: GOOD,
    resource: RESOURCE,
    amountUsd: 0.01,
    account: acc,
    fetch: stubFetch(TERMS, GOOD, "1000000"),
  });
  assert.equal(r.status, "refused");
  assert.equal(signed.length, 0);
  assert.ok(r.decision.reason_codes.includes("price_above_declared"));
});

test("V3 先頭に高い accept: 2件目が正しくても先頭が高額なら refused", async () => {
  const signed = [];
  const acc = { ...account, signTypedData: async () => (signed.push(1), "0x" + "00".repeat(65)) };
  const highFirst = [{ scheme: "exact", network: "eip155:8453", amount: "1000000", asset: USDC, payTo: GOOD }];
  const r = await payOrRefuse({
    payee: GOOD,
    resource: RESOURCE,
    amountUsd: 1,
    account: acc,
    fetch: stubFetch(TERMS, GOOD, "10000", highFirst),
  });
  assert.equal(r.status, "refused");
  assert.equal(signed.length, 0);
});

test("V4 ALLOW なのに verified_terms も payees も無い → refused", async () => {
  const fetch = stubFetch(null, GOOD, "10000");
  const stubFetchExplicitNull = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes("/decision")) {
      return new Response(
        JSON.stringify({ ...decisionBody(null), verified_terms: null }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return fetch(input, init);
  };
  const r = await payOrRefuse({
    payee: GOOD,
    resource: RESOURCE,
    amountUsd: 0.01,
    account,
    fetch: stubFetchExplicitNull,
  });
  assert.equal(r.status, "refused");
  assert.ok(r.decision.reason_codes.includes("evidence_unavailable"));
});

test("V4b ALLOW で verified_terms キーが無く payees も無い → refused", async () => {
  const fetch = stubFetch(TERMS, GOOD, "10000");
  const stubFetchNoKey = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes("/decision")) {
      const body = { ...decisionBody(TERMS) };
      delete body.verified_terms;
      return new Response(JSON.stringify(body), { status: 200 });
    }
    return fetch(input, init);
  };
  const r = await payOrRefuse({
    payee: GOOD,
    resource: RESOURCE,
    amountUsd: 0.01,
    account,
    fetch: stubFetchNoKey,
  });
  assert.equal(r.status, "refused");
  assert.ok(r.decision.reason_codes.includes("evidence_unavailable"));
});

const warnDecisionBody = (terms) => ({
  ...decisionBody(terms),
  recommendation: "WARN",
  reason_codes: ["l1_latest_failed"],
  facts: { l1: { n_delivered: 3, n_attempts: 4 } },
});

const waivePolicy = { requireVet402Allow: false, evidence: { minL1Deliveries: 1 } };

test("V6 WARN 免除＋床＋verified_terms 超過 → refused・price_above_declared・署名0", async () => {
  const signed = [];
  const acc = { ...account, signTypedData: async () => (signed.push(1), "0x" + "00".repeat(65)) };
  const fetch = async (input, init = {}) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes("/decision")) {
      return new Response(JSON.stringify(warnDecisionBody(TERMS)), { status: 200 });
    }
    return stubFetch(TERMS, GOOD, "1000000")(input, init);
  };
  const r = await payOrRefuse({
    payee: GOOD,
    resource: RESOURCE,
    amountUsd: 1,
    account: acc,
    fetch,
    policy: waivePolicy,
  });
  assert.equal(r.status, "refused");
  assert.equal(signed.length, 0);
  assert.ok(r.decision.reason_codes.includes("price_above_declared"));
});

test("V7 WARN 免除＋床＋verified_terms 一致 → paid", async () => {
  const signed = [];
  const acc = { ...account, signTypedData: async () => (signed.push(1), "0x" + "00".repeat(65)) };
  const fetch = async (input, init = {}) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes("/decision")) {
      return new Response(JSON.stringify(warnDecisionBody(TERMS)), { status: 200 });
    }
    return stubFetch(TERMS, GOOD, "10000")(input, init);
  };
  const r = await payOrRefuse({
    payee: GOOD,
    resource: RESOURCE,
    amountUsd: 0.01,
    account: acc,
    fetch,
    policy: waivePolicy,
  });
  assert.equal(r.status, "paid");
  assert.equal(signed.length, 1);
});

test("S7 WARN+allowWarn verified_terms:null payees name GOOD 402 payTo=EVIL → refused・署名0", async () => {
  const signed = [];
  const acc = { ...account, signTypedData: async () => (signed.push(1), "0x" + "00".repeat(65)) };
  const body = {
    ...decisionBody(null, [`eip155:8453:${GOOD}`]),
    recommendation: "WARN",
    reason_codes: ["l1_latest_failed"],
    facts: { payees: [`eip155:8453:${GOOD}`], l1: { n_delivered: 3, n_attempts: 4 } },
  };
  const fetch = async (input, init = {}) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes("/decision")) return new Response(JSON.stringify(body), { status: 200 });
    return stubFetch(null, EVIL, "1000000")(input, init);
  };
  const r = await pay(RESOURCE, undefined, { account: acc, fetch, allowWarn: true });
  assert.equal(r.status, "refused");
  assert.equal(signed.length, 0);
  assert.ok(r.reasonCodes.includes("payee_mismatch"));
});

test("S9 ALLOW verified_terms:null payees match honest payTo price x20 → price_unverified", async () => {
  const signed = [];
  const acc = { ...account, signTypedData: async () => (signed.push(1), "0x" + "00".repeat(65)) };
  const fetch = async (input, init = {}) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes("/decision")) {
      return new Response(JSON.stringify(decisionBody(null, [`eip155:8453:${GOOD}`])), { status: 200 });
    }
    return stubFetch(null, GOOD, "1000000")(input, init);
  };
  const r = await pay(RESOURCE, undefined, { account: acc, fetch });
  assert.equal(r.status, "refused");
  assert.equal(signed.length, 0);
  assert.ok(r.reasonCodes.includes("price_unverified"));
});

test("T3 cross-rail payee not on accept chain → payee_unverified_on_rail（payee_mismatch ではない）", async () => {
  const signed = [];
  const acc = { ...account, signTypedData: async () => (signed.push(1), "0x" + "00".repeat(65)) };
  const bscTerms = {
    pay_to: GOOD,
    asset: "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d",
    amount: "10000",
    network: "eip155:56",
    scheme: "exact",
  };
  const fetch = async (input, init = {}) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes("/decision")) {
      return new Response(
        JSON.stringify({
          ...decisionBody(bscTerms, [`eip155:56:${GOOD}`]),
        }),
        { status: 200 },
      );
    }
    return stubFetch(bscTerms, GOOD, "10000")(input, init);
  };
  const r = await pay(RESOURCE, undefined, { account: acc, fetch });
  assert.equal(r.status, "refused");
  assert.equal(signed.length, 0);
  assert.ok(r.reasonCodes.includes("payee_unverified_on_rail"));
  assert.ok(!r.reasonCodes.includes("payee_mismatch"));
});

test("S10a same chain wrong decimals → price_unverified（raw 単位では比べない）", async () => {
  const signed = [];
  const acc = { ...account, signTypedData: async () => (signed.push(1), "0x" + "00".repeat(65)) };
  const badDec = {
    ...TERMS,
    decimals: 18,
    amount: "100",
  };
  const fetch = async (input, init = {}) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes("/decision")) return new Response(JSON.stringify(decisionBody(badDec)), { status: 200 });
    return stubFetch(badDec, GOOD, "1000000")(input, init);
  };
  const r = await pay(RESOURCE, undefined, { account: acc, fetch });
  assert.equal(r.status, "refused");
  assert.equal(signed.length, 0);
  assert.ok(r.reasonCodes.includes("price_unverified"));
  assert.ok(!r.reasonCodes.includes("price_above_declared"));
});

test("S10 verified_terms on another chain decimals → price_unverified", async () => {
  const signed = [];
  const acc = { ...account, signTypedData: async () => (signed.push(1), "0x" + "00".repeat(65)) };
  const bscTerms = {
    pay_to: GOOD,
    asset: "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d",
    amount: "50000000000000000",
    network: "eip155:56",
    scheme: "exact",
  };
  const fetch = async (input, init = {}) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes("/decision")) {
      return new Response(
        JSON.stringify({
          ...decisionBody(bscTerms, [`eip155:8453:${GOOD}`]),
        }),
        { status: 200 },
      );
    }
    return stubFetch(bscTerms, GOOD, "1000000")(input, init);
  };
  const r = await pay(RESOURCE, undefined, { account: acc, fetch });
  assert.equal(r.status, "refused");
  assert.equal(signed.length, 0);
  assert.ok(r.reasonCodes.includes("price_unverified"));
});

test("S10b Stellar 7-digit 402 vs 6-digit verified_terms → price_unverified", () => {
  const stellar = "stellar:pubnet";
  const asset = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";
  const decision = {
    verified_terms: {
      pay_to: GOOD,
      asset,
      amount: "1000000",
      network: stellar,
      scheme: "exact",
      decimals: 6,
    },
    facts: { payees: [`${stellar}:${GOOD}`] },
  };
  const accept = {
    scheme: "exact",
    network: stellar,
    asset,
    amount: "10000000",
    payTo: GOOD,
  };
  const reasons = matchDeclaredPayTerms(decision, accept, { network: stellar }, true);
  assert.ok(reasons !== null && reasons.includes("price_unverified"));
  assert.ok(!reasons.includes("price_above_declared"));
});

test("V5 skipVerifiedTermsCheck で照合を外せる", async () => {
  const signed = [];
  const acc = { ...account, signTypedData: async () => (signed.push(1), "0x" + "00".repeat(65)) };
  const r = await payOrRefuse({
    payee: EVIL,
    resource: RESOURCE,
    amountUsd: 1,
    account: acc,
    fetch: stubFetch(TERMS, EVIL, "1000000"),
    policy: { skipVerifiedTermsCheck: true },
  });
  assert.notEqual(r.status, "refused");
});
// 11/22 証明の監査 proof-payaudit-1: vet402 が別の網（Celo・Arc・Arbitrum など）の USDC で確かめ、
// 買い手が Base の USDC で払う売り手を、網が違うだけで止めない。
import { readFileSync } from "node:fs";
const LIVE = JSON.parse(readFileSync(new URL("./fixtures/live-decisions-1122.json", import.meta.url), "utf8")).items;

function liveFetch(vt, payees, payTo, amount) {
  const decision = decisionBody(vt, payees);
  return async (input, init = {}) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes("/decision")) return new Response(JSON.stringify(decision), { status: 200 });
    return stubFetch(vt, payTo, amount)(input, init);
  };
}

test("live sample: every delivered resource whose payee vet402 knows on Base is paid at its verified USDC price", async () => {
  let paid = 0;
  for (const { vt, payees } of LIVE) {
    if (vt.network === "stellar:pubnet") continue;
    const basePayee = payees.find((p) => p.startsWith("eip155:8453:"));
    assert.ok(basePayee, "fixture rows all carry a Base payee");
    const payTo = basePayee.split(":")[2];
    const r = await pay(RESOURCE, undefined, { account, fetch: liveFetch(vt, payees, payTo, vt.amount) });
    assert.equal(r.status, "paid", `${vt.network} ${vt.asset}: ${r.status} ${JSON.stringify(r.reasonCodes ?? [])}`);
    paid += 1;
  }
  assert.ok(paid > 0);
  assert.equal(paid, LIVE.filter((row) => row.vt.network !== "stellar:pubnet").length);
});

test("cross-chain USDC: a price above the verified amount is still refused (price_above_declared)", async () => {
  const celo = LIVE.find((x) => x.vt.network === "eip155:42220");
  const payTo = celo.payees[0].split(":")[2];
  const higher = String(BigInt(celo.vt.amount) + 1n);
  const r = await pay(RESOURCE, undefined, { account, fetch: liveFetch(celo.vt, celo.payees, payTo, higher) });
  assert.equal(r.status, "refused");
  assert.ok(r.reasonCodes.includes("price_above_declared"), JSON.stringify(r.reasonCodes));
});

test("cross-chain USDC: a payTo vet402 does not know on Base is refused (payee_unverified_on_rail)", async () => {
  const arb = LIVE.find((x) => x.vt.network === "eip155:42161");
  const r = await pay(RESOURCE, undefined, { account, fetch: liveFetch(arb.vt, arb.payees, EVIL, arb.vt.amount) });
  assert.equal(r.status, "refused");
  assert.ok(r.reasonCodes.includes("payee_unverified_on_rail"), JSON.stringify(r.reasonCodes));
});
