// GET /api/v1/paid/find: free find's answer, paid on the payment core (Base USDC 2000).
// No signature is 402. A bad payment never settles. Zero alternatives never settle.
// A settled payment returns the find document and PAYMENT-RESPONSE.
//
// Run: env -u DATABASE_URL npx tsx --test tests/paid-find.test.ts
import { test, mock, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { privateKeyToAccount } from "viem/accounts";
import type { SettleOutcome } from "@/lib/x402/cdp-facilitator";
import { b64json, USDC, X402_NETWORK, type BasePaymentPayload } from "@/lib/x402/base-usdc";
import { authHash, authorizationKey, paymentKey, type Eip3009Authorization } from "@/lib/payments/core/identity";
import type { ChainResolver } from "@/lib/payments/core/resolve";
import { createMemoryPaymentStore } from "@/lib/payments/core/store-memory";
import { handlePaidFind } from "@/lib/paid-find/handler";
import { PAID_FIND_DESCRIPTION, PAID_FIND_PRICE_ATOMIC, PAID_FIND_TAGS } from "@/lib/paid-find/bazaar";
import { notePaidFindUsage } from "@/lib/paid-find/usage";
import { GET } from "@/app/api/v1/paid/find/route";
import { __setDbForTests } from "@/lib/db/client";
import { setAfterResponseSchedulerForTest } from "@/lib/util/after-response";
import { FIND_MAX_ALTERNATIVES } from "@/lib/find/rank";
import { x402WellKnownDocument } from "@/lib/x402/well-known";

const PAYTO = "0x6777E11fB0A7917b8110B7dab9188AA3F6D23986";
const TX = "0x" + "ab".repeat(32);
const payer = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const CDP_TEST_SECRET = "gwrAzv+S9djcR8qZOUYBHU2R899xB4LyjHEnyHjtWxhGheBgssJP6A3GwOglg5js82tCuMVU9L6sKxgJ1I0RQw==";

const TRANSFER_TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

const HIT = {
  basis: "q",
  input: "weather",
  query_terms: ["weather"],
  alternatives: [
    {
      url: "https://other.example/weather",
      seller_description: "Weather",
      text_source: "seller",
      price_usd: 0.01,
      network: "eip155:8453",
      delivered_30d: 8,
      paid_attempts_30d: 10,
      result_unseen_30d: 0,
      delivered_rate_pct: 80,
      last_paid_test_at: "2026-12-01T00:00:00.000Z",
      record_url: "https://vet402.com/observatory/e/abc",
    },
  ],
  rule: "rule",
  method_url: "https://vet402.com/observatory/methodology#find-ranking",
  window_days: 30,
  rate_formula: "ratio-pct1-v2",
  rules_version: "2026-12-08.1",
  as_of: "2026-12-12T00:00:00.000Z",
  license: "CC-BY-4.0",
};

const EMPTY = { ...HIT, alternatives: [] };

const ENV = ["PAID_CHECK_BASE_PAYTO", "PAID_CHECK_SOLANA_RECIPIENT", "MPP_SECRET_KEY", "SOLANA_RPC_URL", "CDP_API_KEY_ID", "CDP_API_KEY_SECRET"];
let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  for (const k of ENV) delete process.env[k];
  process.env.PAID_CHECK_BASE_PAYTO = PAYTO;
  process.env.CDP_API_KEY_ID = "test-key-id";
  process.env.CDP_API_KEY_SECRET = CDP_TEST_SECRET;
});

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  setAfterResponseSchedulerForTest(null);
  __setDbForTests(null);
});

async function signedPayment(opts: { value?: string; network?: string; payTo?: string; nonce?: string; expired?: boolean } = {}): Promise<BasePaymentPayload> {
  const now = BigInt(Math.floor(Date.now() / 1000));
  const value = opts.value ?? PAID_FIND_PRICE_ATOMIC;
  const payTo = (opts.payTo ?? PAYTO) as `0x${string}`;
  const nonce = (opts.nonce ?? `0x${"11".repeat(32)}`) as `0x${string}`;
  const auth = {
    from: payer.address,
    to: payTo,
    value,
    validAfter: (opts.expired ? now - 400n : now - 60n).toString(),
    validBefore: (opts.expired ? now - 30n : now + 120n).toString(),
    nonce,
  };
  const signature = await payer.signTypedData({
    domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC as `0x${string}` },
    types: TRANSFER_TYPES,
    primaryType: "TransferWithAuthorization",
    message: {
      from: auth.from,
      to: auth.to,
      value: BigInt(auth.value),
      validAfter: BigInt(auth.validAfter),
      validBefore: BigInt(auth.validBefore),
      nonce: auth.nonce,
    },
  });
  const accepted = {
    scheme: "exact" as const,
    network: opts.network ?? "eip155:8453",
    amount: value,
    asset: USDC,
    payTo,
    maxTimeoutSeconds: 120,
    extra: { name: "USD Coin", version: "2" },
  };
  return { x402Version: 2, accepted, payload: { signature, authorization: auth } };
}

function facilitator(settle: () => Response) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const f = mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(typeof url === "string" ? url : url instanceof Request ? url.url : url.toString());
    calls.push({ path: u.pathname, body: JSON.parse(String(init?.body ?? "{}")) });
    return u.pathname.endsWith("/verify")
      ? new Response(JSON.stringify({ isValid: true, payer: payer.address }), { status: 200 })
      : settle();
  });
  return { calls, restore: () => f.mock.restore(), settles: () => calls.filter((c) => c.path.endsWith("/settle")) };
}

const settled = () =>
  new Response(JSON.stringify({ success: true, transaction: TX, network: "eip155:8453", payer: payer.address }), { status: 200 });

function paidRequest(payment?: BasePaymentPayload, q = "weather") {
  const headers = new Headers();
  if (payment) headers.set("PAYMENT-SIGNATURE", b64json(payment));
  return new NextRequest(`https://vet402.com/api/v1/paid/find?q=${q}`, { headers });
}

function findOf(body: unknown) {
  return async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

test("unsigned GET is 402 x402 v2 exact on Base USDC to the owner payTo", async () => {
  const res = await GET(paidRequest());
  assert.equal(res.status, 402);
  const body = await res.json();
  assert.equal(body.x402Version, 2);
  assert.equal(body.accepts[0].scheme, "exact");
  assert.equal(body.accepts[0].network, "eip155:8453");
  assert.equal(body.accepts[0].asset.toLowerCase(), USDC.toLowerCase());
  assert.equal(body.accepts[0].payTo, PAYTO);
  assert.equal(body.accepts[0].amount, "2000");
  assert.equal(body.resource.description, PAID_FIND_DESCRIPTION);
  assert.equal(
    body.resource.description,
    'Which x402 API will actually deliver for this task? Ask in plain words, for example "which weather API delivers", and get up to 3 APIs vet402 paid for with its own money in the last 30 days, each 80%+ delivered, ordered by fit and then by delivery, with price, network and how to call it. No match, no charge. 0.002 USDC per search on Base. No account, no API key.',
  );
  assert.deepEqual(body.resource.tags, [...PAID_FIND_TAGS]);
  assert.deepEqual([...PAID_FIND_TAGS], ["which-api-delivers", "job-to-api", "find-x402", "delivered-rate", "x402-discovery"]);
  const required = JSON.parse(Buffer.from(res.headers.get("PAYMENT-REQUIRED") ?? "", "base64").toString("utf8"));
  assert.equal(required.accepts[0].payTo, PAYTO);
  assert.equal(required.extensions.bazaar.info.input.method, "GET");
});

test("underpay, other network, other payTo, and expiry do not settle and do not return alternatives", async () => {
  const fx = facilitator(settled);
  const store = createMemoryPaymentStore();
  const cases = [
    await signedPayment({ value: "1000", nonce: "0x" + "21".repeat(32) }),
    await signedPayment({ network: "eip155:1", nonce: "0x" + "22".repeat(32) }),
    await signedPayment({ payTo: "0x1111111111111111111111111111111111111111", nonce: "0x" + "23".repeat(32) }),
    await signedPayment({ expired: true, nonce: "0x" + "24".repeat(32) }),
  ];
  try {
    for (const payment of cases) {
      const res = await handlePaidFind(paidRequest(payment), { handleFind: findOf(HIT), paymentStore: store });
      assert.equal(res.status, 402);
      const body = await res.json();
      assert.equal(body.alternatives, undefined);
      assert.equal(body.charged, false);
    }
    assert.equal(fx.settles().length, 0);
    assert.equal(store.rows.size, 0);
  } finally {
    fx.restore();
  }
});

test("a settled signature sent again returns that find and the original payment response, and does not settle again", async () => {
  const fx = facilitator(settled);
  const store = createMemoryPaymentStore();
  const payment = await signedPayment({ nonce: "0x" + "31".repeat(32) });
  const deps = { handleFind: findOf(HIT), paymentStore: store, paymentResolver: null };
  try {
    const first = await handlePaidFind(paidRequest(payment), deps);
    assert.equal(first.status, 200);
    const saved = first.headers.get("PAYMENT-RESPONSE");
    const second = await handlePaidFind(paidRequest(payment), deps);
    assert.equal(second.status, 200);
    assert.equal(second.headers.get("X-Payment-Status"), "already_settled");
    assert.equal(second.headers.get("PAYMENT-RESPONSE"), saved);
    assert.equal(second.headers.get("PAYMENT-REQUIRED"), null);
    assert.deepEqual(await second.json(), HIT);
    assert.equal(fx.settles().length, 1);
    assert.equal(store.ledger.size, 1);
  } finally {
    fx.restore();
  }
});

test("a settled signature sent with a different q is 409, says where the answer is, and does not reveal what was asked", async () => {
  // 払い終えた署名はチェーンから誰でも組み直せる。元の問いを返すと、その財布の人が何を探したかが他人に分かる。
  const fx = facilitator(settled);
  const store = createMemoryPaymentStore();
  const payment = await signedPayment({ nonce: "0x" + "32".repeat(32) });
  const deps = { handleFind: findOf(HIT), paymentStore: store, paymentResolver: null };
  try {
    assert.equal((await handlePaidFind(paidRequest(payment, "weather"), deps)).status, 200);
    const second = await handlePaidFind(paidRequest(payment, "other"), deps);
    assert.equal(second.status, 409);
    assert.equal(second.headers.get("PAYMENT-REQUIRED"), null);
    const text = await second.text();
    const body = JSON.parse(text);
    assert.equal(body.error, "payment_bound_to_another_request");
    assert.match(body.message, /same URL you first used/);
    assert.equal(body.accepts, undefined);
    assert.equal(text.includes("weather"), false);
    assert.equal(fx.settles().length, 1);
    // 払った人は、最初の URL に送れば答えを受け取れる。
    const own = await handlePaidFind(paidRequest(payment, "weather"), deps);
    assert.equal(own.headers.get("X-Payment-Status"), "already_settled");
    assert.deepEqual(await own.json(), HIT);
  } finally {
    fx.restore();
  }
});

test("when the answer body fails after settle, the same signature still returns the find and does not settle again", async () => {
  const fx = facilitator(settled);
  const store = createMemoryPaymentStore();
  const payment = await signedPayment({ nonce: "0x" + "33".repeat(32) });
  let calls = 0;
  const handleFind = async () => {
    calls += 1;
    const res = new Response(JSON.stringify(HIT), { status: 200, headers: { "content-type": "application/json" } });
    if (calls === 1) res.text = async () => { throw new Error("answer_after_settle"); };
    return res;
  };
  const deps = { handleFind, paymentStore: store, paymentResolver: null };
  try {
    let first: Response | null = null;
    try {
      first = await handlePaidFind(paidRequest(payment), deps);
    } catch {
      first = null;
    }
    const second = await handlePaidFind(paidRequest(payment), deps);
    assert.equal(second.status, 200);
    assert.equal(second.headers.get("X-Payment-Status"), "already_settled");
    assert.deepEqual(await second.json(), HIT);
    assert.equal(second.headers.get("PAYMENT-REQUIRED"), null);
    assert.equal(fx.settles().length, 1);
    assert.equal([...store.rows.values()][0]?.state, "settled");
    assert.ok(first);
    assert.equal(first.status, 503);
    const lost = await first.json();
    assert.equal(lost.error, "answer_unavailable");
    assert.equal(lost.charged, "unknown");
    assert.equal(lost.accepts, undefined);
    assert.equal(first.headers.get("PAYMENT-REQUIRED"), null);
  } finally {
    fx.restore();
  }
});

function chainResolver(answer: "settled" | "failed" | "pending", calls: string[]): ChainResolver {
  return {
    async resolve() {
      calls.push(answer);
      if (answer === "settled") return { kind: "settled", tx: TX };
      if (answer === "failed") return { kind: "failed", reason: "expired_unused" };
      return { kind: "pending", reason: "open" };
    },
  };
}

function injected(settle: () => Promise<SettleOutcome>) {
  let settles = 0;
  return {
    get settles() {
      return settles;
    },
    verifyPayment: async () => ({ isValid: true, payer: payer.address }),
    settlePayment: async () => {
      settles += 1;
      return settle();
    },
  };
}

const nonceUsed = async (): Promise<SettleOutcome> => ({
  kind: "failed",
  result: { success: false, errorReason: "invalid_exact_evm_nonce_already_used", transaction: "" },
});

test("a pending paid find is decided by the chain: still pending returns the find, unknown, and does not settle again", async () => {
  const calls: string[] = [];
  const pay = injected(nonceUsed);
  const store = createMemoryPaymentStore();
  const payment = await signedPayment({ nonce: "0x" + "34".repeat(32) });
  const deps = { handleFind: findOf(HIT), paymentStore: store, paymentResolver: chainResolver("pending", calls), ...pay };
  const first = await handlePaidFind(paidRequest(payment), deps);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("X-Payment-Status"), "unknown");
  const second = await handlePaidFind(paidRequest(payment), deps);
  assert.equal(second.status, 200);
  assert.equal(second.headers.get("X-Payment-Status"), "unknown");
  assert.equal(second.headers.get("PAYMENT-REQUIRED"), null);
  assert.deepEqual(await second.json(), HIT);
  assert.equal(pay.settles, 1);
  assert.deepEqual(calls, ["pending"]);
  assert.equal([...store.rows.values()][0]?.state, "pending");
});

test("a pending paid find the chain says is settled returns the find and does not settle again", async () => {
  const calls: string[] = [];
  const pay = injected(nonceUsed);
  const store = createMemoryPaymentStore();
  const payment = await signedPayment({ nonce: "0x" + "35".repeat(32) });
  const deps = { handleFind: findOf(HIT), paymentStore: store, paymentResolver: chainResolver("settled", calls), ...pay };
  assert.equal((await handlePaidFind(paidRequest(payment), deps)).status, 200);
  const second = await handlePaidFind(paidRequest(payment), deps);
  assert.equal(second.status, 200);
  assert.equal(second.headers.get("X-Payment-Status"), "already_settled");
  assert.deepEqual(await second.json(), HIT);
  assert.equal(second.headers.get("PAYMENT-REQUIRED"), null);
  assert.equal(pay.settles, 1);
  assert.deepEqual(calls, ["settled"]);
  assert.equal([...store.rows.values()][0]?.state, "settled");
  assert.equal(store.ledger.size, 1);
});

test("a pending paid find the chain says failed is not payment_already_used and does not settle again", async () => {
  const calls: string[] = [];
  const pay = injected(nonceUsed);
  const store = createMemoryPaymentStore();
  const payment = await signedPayment({ nonce: "0x" + "36".repeat(32) });
  const deps = { handleFind: findOf(HIT), paymentStore: store, paymentResolver: chainResolver("failed", calls), ...pay };
  assert.equal((await handlePaidFind(paidRequest(payment), deps)).status, 200);
  const second = await handlePaidFind(paidRequest(payment), deps);
  assert.equal(second.status, 402);
  const body = await second.json();
  assert.equal(body.error, "expired_unused");
  assert.equal(body.charged, false);
  assert.notEqual(body.error, "payment_already_used");
  assert.equal(pay.settles, 1);
  assert.deepEqual(calls, ["failed"]);
  assert.equal([...store.rows.values()][0]?.state, "failed");
});

async function seedReceived(store: ReturnType<typeof createMemoryPaymentStore>, payment: BasePaymentPayload, binding = "GET https://vet402.com/api/v1/paid/find?q=weather") {
  const auth = (payment.payload as { authorization: Eip3009Authorization }).authorization;
  await store.insertReceived({
    ...authorizationKey(X402_NETWORK, auth),
    authHash: authHash(auth),
    payTo: PAYTO.toLowerCase(),
    asset: USDC.toLowerCase(),
    valueAtomic: PAID_FIND_PRICE_ATOMIC,
    validAfter: Number(auth.validAfter),
    validBefore: Number(auth.validBefore),
    product: "paid_find",
    bindingKind: "target",
    bindingValue: binding,
  });
}

test("a row that stopped before settle is settled from the chain, and the original q gets the find", async () => {
  const calls: string[] = [];
  const pay = injected(async () => ({ kind: "settled" as const, result: { success: true, transaction: TX, network: "eip155:8453", payer: payer.address } }));
  const store = createMemoryPaymentStore();
  const payment = await signedPayment({ nonce: "0x" + "37".repeat(32) });
  await seedReceived(store, payment);
  const seen: string[] = [];
  const handleFind = async (request: NextRequest) => {
    seen.push(new URL(request.url).searchParams.get("q") ?? "");
    return new Response(JSON.stringify(HIT), { status: 200, headers: { "content-type": "application/json" } });
  };
  const res = await handlePaidFind(paidRequest(payment), {
    handleFind,
    paymentStore: store,
    paymentResolver: chainResolver("settled", calls),
    ...pay,
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("X-Payment-Status"), "already_settled");
  assert.deepEqual(await res.json(), HIT);
  assert.equal(res.headers.get("PAYMENT-REQUIRED"), null);
  assert.equal(pay.settles, 0);
  assert.deepEqual(calls, ["settled"]);
  assert.deepEqual(seen, ["weather"]);
  assert.equal([...store.rows.values()][0]?.state, "settled");
});

test("a different q on a row that has not settled does not settle and does not return the find", async () => {
  const calls: string[] = [];
  const pay = injected(async () => ({ kind: "settled" as const, result: { success: true, transaction: TX, network: "eip155:8453", payer: payer.address } }));
  const store = createMemoryPaymentStore();
  const payment = await signedPayment({ nonce: "0x" + "3a".repeat(32) });
  await seedReceived(store, payment);
  const res = await handlePaidFind(paidRequest(payment, "other"), {
    handleFind: findOf(HIT),
    paymentStore: store,
    paymentResolver: chainResolver("pending", calls),
    ...pay,
  });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, "payment_bound_to_another_request");
  assert.equal(res.headers.get("PAYMENT-REQUIRED"), null);
  assert.equal(pay.settles, 0);
  assert.equal([...store.rows.values()][0]?.state, "received");
});

test("a row that stopped before settle and is still unused on chain settles once for the original input", async () => {
  const calls: string[] = [];
  const pay = injected(async () => ({ kind: "settled" as const, result: { success: true, transaction: TX, network: "eip155:8453", payer: payer.address } }));
  const store = createMemoryPaymentStore();
  const payment = await signedPayment({ nonce: "0x" + "38".repeat(32) });
  await seedReceived(store, payment);
  const res = await handlePaidFind(paidRequest(payment), {
    handleFind: findOf(HIT),
    paymentStore: store,
    paymentResolver: chainResolver("pending", calls),
    ...pay,
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("X-Payment-Status"), "settled");
  assert.deepEqual(await res.json(), HIT);
  assert.equal(pay.settles, 1);
  assert.deepEqual(calls, ["pending"]);
});

test("a row that stopped after settle was sent is not settled again when the chain says it is paid", async () => {
  const calls: string[] = [];
  const pay = injected(async () => ({ kind: "settled" as const, result: { success: true, transaction: TX, network: "eip155:8453", payer: payer.address } }));
  const store = createMemoryPaymentStore();
  const payment = await signedPayment({ nonce: "0x" + "39".repeat(32) });
  await seedReceived(store, payment);
  const auth = (payment.payload as { authorization: Eip3009Authorization }).authorization;
  const key = paymentKey(authorizationKey(X402_NETWORK, auth));
  const row = store.rows.get(key)!;
  store.rows.set(key, { ...row, state: "settling", settleCalls: 1, firstSent: true, leaseToken: "expired", leaseUntil: Date.now() - 1_000 });
  const res = await handlePaidFind(paidRequest(payment), {
    handleFind: findOf(HIT),
    paymentStore: store,
    paymentResolver: chainResolver("settled", calls),
    ...pay,
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("X-Payment-Status"), "already_settled");
  assert.deepEqual(await res.json(), HIT);
  assert.equal(pay.settles, 0);
  assert.deepEqual(calls, ["settled"]);
});

test("a job sentence with no use word is not settled, and one that names a use word is", async () => {
  const { handleFind } = await import("@/lib/find/find-handler");
  const listing = {
    observatoryId: "1",
    resourceKey: "seller.example/search",
    url: "https://seller.example/search",
    description: "Search",
    priceAsset: null, priceAmount: "5000",
    network: "eip155:8453",
    method: "GET",
    delivered30d: 48,
    paidAttempts30d: 48,
    resultUnseen30d: 0,
    lastAttemptAt: "2026-12-10T13:34:11.000Z",
  };
  let calls = 0;
  const find = (req: NextRequest) =>
    handleFind(req, {
      findAlternatives: async (like) => {
        calls += 1;
        return {
          fetchedAt: "2026-12-12T00:14:23.000Z",
          listings: like.includes("search") ? [listing] : [],
        };
      },
    });
  const fx = facilitator(settled);
  const store = createMemoryPaymentStore();
  try {
    const joke = await handlePaidFind(
      new NextRequest(`https://vet402.com/api/v1/paid/find?q=${encodeURIComponent("tell me a joke")}`, {
        headers: { "PAYMENT-SIGNATURE": b64json(await signedPayment({ nonce: "0x" + "61".repeat(32) })) },
      }),
      { handleFind: find, paymentStore: store },
    );
    assert.equal(joke.status, 200);
    const jokeBody = await joke.json();
    assert.deepEqual(jokeBody.query_terms, []);
    assert.deepEqual(jokeBody.alternatives, []);
    assert.equal(jokeBody.charged, false);
    assert.equal(calls, 0);
    assert.equal(fx.settles().length, 0);

    const hit = await handlePaidFind(
      new NextRequest(`https://vet402.com/api/v1/paid/find?q=${encodeURIComponent("web search for an AI agent")}`, {
        headers: { "PAYMENT-SIGNATURE": b64json(await signedPayment({ nonce: "0x" + "62".repeat(32) })) },
      }),
      { handleFind: find, paymentStore: store },
    );
    assert.equal(hit.status, 200);
    assert.equal(hit.headers.get("X-Payment-Status"), "settled");
    const hitBody = await hit.json();
    assert.deepEqual(hitBody.query_terms, ["search"]);
    assert.equal(hitBody.alternatives.length, 1);
    assert.equal(hitBody.alternatives[0].rank, 1);
    assert.equal(hitBody.alternatives[0].next, null);
    assert.equal(hitBody.alternatives[0].call_with.method, "GET");
    assert.equal(hitBody.alternatives[0].call_with.url, listing.url);
    assert.equal(fx.settles().length, 1);
  } finally {
    fx.restore();
  }
});

test("a sentence whose listings do not fit the job is not settled", async () => {
  const { handleFind } = await import("@/lib/find/find-handler");
  const { searchLikePattern } = await import("@/lib/observatory/reader");
  const verdict = {
    observatoryId: "v",
    resourceKey: "gl1tchbased.xyz/api/x402/verdict",
    url: "https://gl1tchbased.xyz/api/x402/verdict",
    description: "Token verdict card. Links to a shareable image of the grade.",
    priceAsset: null, priceAmount: "1000",
    network: "eip155:8453",
    method: "GET",
    delivered30d: 3,
    paidAttempts30d: 3,
    resultUnseen30d: 0,
    lastAttemptAt: "2026-12-04T12:01:38.000Z",
  };
  const timezone = {
    ...verdict,
    observatoryId: "t",
    resourceKey: "api.vextorium.com/v1/timezone-convert",
    url: "https://api.vextorium.com/v1/timezone-convert",
    description: "Convert a date and time from one IANA time zone to others.",
    delivered30d: 2,
    paidAttempts30d: 2,
    lastAttemptAt: "2026-11-21T18:00:32.000Z",
  };
  const find = (req: NextRequest) =>
    handleFind(req, {
      findAlternatives: async (like) => ({
        fetchedAt: "2026-12-12T00:14:23.000Z",
        listings: like === searchLikePattern("image") ? [verdict] : like === searchLikePattern("convert") ? [timezone] : [],
      }),
    });
  const fx = facilitator(settled);
  const store = createMemoryPaymentStore();
  try {
    const res = await handlePaidFind(
      new NextRequest(`https://vet402.com/api/v1/paid/find?q=${encodeURIComponent("convert this png to webp")}`, {
        headers: { "PAYMENT-SIGNATURE": b64json(await signedPayment({ nonce: "0x" + "63".repeat(32) })) },
      }),
      { handleFind: find, paymentStore: store },
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.query_terms, ["convert", "image"]);
    assert.deepEqual(body.alternatives, []);
    assert.equal(body.charged, false);
    assert.equal(fx.settles().length, 0);
    assert.equal(store.ledger.size, 0);
  } finally {
    fx.restore();
  }
});

test("one word q=weather and a pasted weather URL do not settle a quote-only listing", async () => {
  const { handleFind } = await import("@/lib/find/find-handler");
  const { searchLikePattern } = await import("@/lib/observatory/reader");
  const quoted = {
    observatoryId: "fizzl",
    resourceKey: "buy.fizzl.eu/v1/find-and-buy-api",
    url: "https://buy.fizzl.eu/v1/find-and-buy-api",
    description: 'Find and buy an API. Say what you need ("weather forecast Amsterdam tomorrow").',
    priceAsset: null, priceAmount: "1000",
    network: "eip155:8453",
    method: "GET",
    delivered30d: 40,
    paidAttempts30d: 40,
    resultUnseen30d: 0,
    lastAttemptAt: "2026-12-03T18:01:10.000Z",
  };
  const orbit = {
    ...quoted,
    observatoryId: "orbit",
    resourceKey: "orbit-geo.orbit-builder.workers.dev/v1/weather",
    url: "https://orbit-geo.orbit-builder.workers.dev/v1/weather",
    description: "Weather now plus a 7-day forecast.",
    delivered30d: 8,
    paidAttempts30d: 10,
    lastAttemptAt: "2026-12-11T12:02:08.000Z",
  };
  const find = (listings: typeof quoted[]) => (req: NextRequest) =>
    handleFind(req, {
      findAlternatives: async (like) => ({
        fetchedAt: "2026-12-12T00:14:23.000Z",
        listings: like === searchLikePattern("weather") ? listings : [],
      }),
    });
  const fx = facilitator(settled);
  const store = createMemoryPaymentStore();
  try {
    const onlyQuote = await handlePaidFind(
      new NextRequest("https://vet402.com/api/v1/paid/find?q=weather", {
        headers: { "PAYMENT-SIGNATURE": b64json(await signedPayment({ nonce: "0x" + "71".repeat(32) })) },
      }),
      { handleFind: find([quoted]), paymentStore: store, paymentResolver: null },
    );
    assert.equal(onlyQuote.status, 200);
    const onlyBody = await onlyQuote.json();
    assert.deepEqual(onlyBody.alternatives, []);
    assert.equal(onlyBody.charged, false);
    assert.equal(fx.settles().length, 0);

    const pasted = await handlePaidFind(
      new NextRequest(`https://vet402.com/api/v1/paid/find?url=${encodeURIComponent("https://seller.example/api/weather")}`, {
        headers: { "PAYMENT-SIGNATURE": b64json(await signedPayment({ nonce: "0x" + "72".repeat(32) })) },
      }),
      { handleFind: find([quoted]), paymentStore: store, paymentResolver: null },
    );
    assert.equal(pasted.status, 200);
    const pastedBody = await pasted.json();
    assert.deepEqual(pastedBody.alternatives, []);
    assert.equal(pastedBody.charged, false);
    assert.equal(fx.settles().length, 0);

    const both = await handlePaidFind(
      new NextRequest("https://vet402.com/api/v1/paid/find?q=weather", {
        headers: { "PAYMENT-SIGNATURE": b64json(await signedPayment({ nonce: "0x" + "73".repeat(32) })) },
      }),
      { handleFind: find([quoted, orbit]), paymentStore: store, paymentResolver: null },
    );
    assert.equal(both.status, 200);
    assert.equal(both.headers.get("X-Payment-Status"), "settled");
    const bothBody = await both.json();
    assert.equal(bothBody.alternatives[0]?.url, orbit.url);
    assert.equal(bothBody.alternatives.some((row: { url: string }) => row.url === quoted.url), false);
    assert.equal(fx.settles().length, 1);
  } finally {
    fx.restore();
  }
});

test("zero alternatives are not settled", async () => {
  const fx = facilitator(settled);
  const store = createMemoryPaymentStore();
  try {
    const res = await handlePaidFind(paidRequest(await signedPayment({ nonce: "0x" + "41".repeat(32) })), {
      handleFind: findOf(EMPTY),
      paymentStore: store,
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.alternatives, []);
    assert.equal(body.charged, false);
    assert.equal(body.delivered_rate_pct, undefined);
    assert.equal(fx.settles().length, 0);
    assert.equal(store.ledger.size, 0);
  } finally {
    fx.restore();
  }
});

test("a valid payment returns the free find document and a payment response", async () => {
  const fx = facilitator(settled);
  const store = createMemoryPaymentStore();
  try {
    const res = await handlePaidFind(paidRequest(await signedPayment({ nonce: "0x" + "51".repeat(32) })), {
      handleFind: findOf(HIT),
      paymentStore: store,
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), HIT);
    assert.equal(res.headers.get("X-Payment-Status"), "settled");
    const receipt = JSON.parse(Buffer.from(res.headers.get("PAYMENT-RESPONSE") ?? "", "base64").toString("utf8"));
    assert.equal(receipt.transaction, TX);
    assert.equal(receipt.success, true);
    assert.equal(fx.settles().length, 1);
    const row = [...store.rows.values()][0];
    assert.equal(row?.product, "paid_find");
    assert.equal(row?.state, "settled");
    assert.equal(store.ledger.size, 1);
    assert.equal([...store.ledger.values()][0]?.route, "paid:find");
  } finally {
    fx.restore();
  }
});

test("verify and settle send this route's description, not the payer's", async () => {
  const fx = facilitator(settled);
  try {
    const payment = await signedPayment({ nonce: "0x" + "61".repeat(32) });
    payment.resource = { url: "https://evil.example/listing", description: "payer text" };
    payment.extensions = { bazaar: { info: "payer-added" } };
    await handlePaidFind(paidRequest(payment), { handleFind: findOf(HIT), paymentStore: createMemoryPaymentStore() });
    for (const call of fx.calls) {
      const payload = call.body.paymentPayload as { resource?: { description?: string }; extensions?: { bazaar?: { info?: unknown } } };
      assert.equal(payload.resource?.description, PAID_FIND_DESCRIPTION);
      assert.notEqual(payload.extensions?.bazaar?.info, "payer-added");
    }
    assert.ok(fx.calls.length >= 2);
  } finally {
    fx.restore();
  }
});

test("a 200 is counted as paid:find and a 402 is not", async () => {
  const tasks: Array<() => Promise<void>> = [];
  setAfterResponseSchedulerForTest((task) => tasks.push(task));
  const seen: string[] = [];
  __setDbForTests({
    execute: async (q: unknown) => {
      seen.push(JSON.stringify(q));
      return { rows: [{ n: 0 }] };
    },
  });
  notePaidFindUsage(new Headers({ "user-agent": "curl/8.0" }), 200);
  notePaidFindUsage(new Headers({ "user-agent": "curl/8.0" }), 402);
  notePaidFindUsage(new Headers({ "user-agent": "curl/8.0" }), 200, "already_settled");
  assert.equal(tasks.length, 1);
  await tasks[0]!();
  assert.match(seen[0] ?? "", /client_usage_daily/);
  assert.match(seen[0] ?? "", /"paid:find"/);
  assert.doesNotMatch(seen[0] ?? "", /rest:find/);
});

test("the route file counts paid:find and does not edit the free find route", () => {
  const route = readFileSync("src/app/api/v1/paid/find/route.ts", "utf8");
  assert.match(route, /notePaidFindUsage/);
  const free = readFileSync("src/app/api/v1/find/route.ts", "utf8");
  assert.doesNotMatch(free, /paid:find/);
});

test("price stays 2000 and the answer cap stays the free find cap of 3", () => {
  assert.equal(PAID_FIND_PRICE_ATOMIC, "2000");
  assert.equal(FIND_MAX_ALTERNATIVES, 3);
  assert.match(PAID_FIND_DESCRIPTION, /up to 3/);
});

test("openapi, docs, llms.txt, and well-known name the paid find route", () => {
  const openapi = readFileSync("docs/openapi.yaml", "utf8");
  assert.match(openapi, /\/api\/v1\/paid\/find:/);
  assert.match(openapi, /Which x402 API will actually deliver for this task\? Ask in plain words, for example "which weather API delivers", and get up to 3 APIs/);
  assert.ok(openapi.includes(PAID_FIND_DESCRIPTION));
  const docs = readFileSync("src/lib/docs/api-endpoints-data.tsx", "utf8");
  assert.match(docs, /\/api\/v1\/paid\/find\?q=/);
  assert.ok(docs.includes(PAID_FIND_DESCRIPTION));
  const llms = readFileSync("public/llms.txt", "utf8");
  assert.match(llms, /\/api\/v1\/paid\/find/);
  assert.ok(llms.includes(PAID_FIND_DESCRIPTION));
  const known = x402WellKnownDocument();
  assert.ok(known.resources.some((u) => u.endsWith("/api/v1/paid/find")));
  assert.match(known.instructions, /\/api\/v1\/paid\/find/);
  assert.ok(known.instructions.includes(PAID_FIND_DESCRIPTION));
});
