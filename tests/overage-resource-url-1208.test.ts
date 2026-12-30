// 2026-12-08: 鍵なしの超過分（overage）の x402 の resource.url に、呼び手が調べた URL のクエリ・#・userinfo を入れない。
// CDP（facilitator）の verify / settle に渡る resource も同じ route だけの値にする。額・payTo・network・asset・scheme は変えない。
// Run: env -u DATABASE_URL npx tsx --test tests/overage-resource-url-1208.test.ts
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { privateKeyToAccount } from "viem/accounts";
import { buildKeylessDailyLimitResponse } from "@/lib/keyless-daily/limit-response";
import { handleKeylessDailyOveragePayment } from "@/lib/keyless-daily/overage-payment";
import { createPaidCheckChainResolver } from "@/lib/paid-check/chain-resolver";
import { overageResource } from "@/lib/keyless-daily/x402-response";
import { BASE_CHAIN_ID, USDC, X402_NETWORK, type BasePaymentPayload } from "@/lib/x402/base-usdc";
import { FakeBaseChain } from "./helpers/pro-usdc-fakes";

const PAY_TO = "0x1111111111111111111111111111111111111111";
const ROUTE = "https://vet402.com/api/v1/decision";
// 生の ? と # を含む呼び出し（#f は vet402 の URL 自身の # になる）と、符号化した呼び出し。
// userinfo つきの URL は Request が作れない（undici が拒む）ので、払い手が送る resource と overageResource で確かめる。
const CALLS = [
  "https://vet402.com/api/v1/decision?url=https://x.example/a?secret=1#f",
  "https://vet402.com/api/v1/decision?url=https%3A%2F%2Fx.example%2Fa%3Fsecret%3D1%23f",
];

const ENV_KEYS = [
  "KEYLESS_DAILY_X402",
  "X402_OVERAGE_PRICE_ATOMIC",
  "PAID_CHECK_BASE_PAYTO",
  "PAID_CHECK_SOLANA_RECIPIENT",
  "MPP_SECRET_KEY",
  "SOLANA_RPC_URL",
  "CDP_API_KEY_ID",
  "CDP_API_KEY_SECRET",
];
let snap: Record<string, string | undefined>;

beforeEach(() => {
  snap = {};
  for (const k of ENV_KEYS) snap[k] = process.env[k];
  delete process.env.DATABASE_URL;
  delete process.env.X402_OVERAGE_PRICE_ATOMIC;
  delete process.env.PAID_CHECK_SOLANA_RECIPIENT;
  delete process.env.MPP_SECRET_KEY;
  delete process.env.SOLANA_RPC_URL;
  process.env.KEYLESS_DAILY_X402 = "1";
  process.env.PAID_CHECK_BASE_PAYTO = PAY_TO;
  process.env.CDP_API_KEY_ID = "test-key-id";
  process.env.CDP_API_KEY_SECRET = "test-key-secret";
});

afterEach(() => {
  for (const [k, v] of Object.entries(snap)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

/** 直す前の値をそのまま書いた期待値（額 2000 = 0.002 USDC・Base・USDC・exact）。 */
const EXPECTED_ACCEPTS = [
  {
    scheme: "exact",
    network: "eip155:8453",
    amount: "2000",
    asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    payTo: PAY_TO,
    maxTimeoutSeconds: 120,
    extra: { name: "USD Coin", version: "2" },
  },
];

function assertNoLeak(url: unknown, where: string) {
  assert.equal(url, ROUTE, `${where}: resource.url は route だけ`);
  const s = String(url);
  for (const bad of ["?", "#", "secret", "x.example", "user", "pw@"]) {
    assert.ok(!s.includes(bad), `${where}: ${bad} を含まない`);
  }
}

function decodeHeader(h: string | null): Record<string, unknown> {
  assert.ok(h, "PAYMENT-REQUIRED header");
  return JSON.parse(Buffer.from(h, "base64").toString("utf8"));
}

test("overageResource は userinfo・クエリ・# を落とす", () => {
  assertNoLeak(overageResource("https://user:pw@vet402.com/api/v1/decision?url=https://x.example/a?secret=1#f").url, "overageResource");
});

test("402（無料枠を超えた時）の本文とヘッダの resource.url にクエリ・#・userinfo が入らない。accepts は変わらない", async () => {
  for (const call of CALLS) {
    const res = await buildKeylessDailyLimitResponse(new NextRequest(call), {});
    assert.equal(res.status, 402);
    const body = (await res.json()) as { resource: { url: string }; accepts: unknown };
    assertNoLeak(body.resource.url, `body ${call}`);
    assert.deepEqual(body.accepts, EXPECTED_ACCEPTS);
    const header = decodeHeader(res.headers.get("PAYMENT-REQUIRED")) as { resource: { url: string }; accepts: unknown };
    assertNoLeak(header.resource.url, `header ${call}`);
    assert.deepEqual(header.accepts, EXPECTED_ACCEPTS);
  }
});

const PAYER_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;

async function signedPayment(resource: unknown): Promise<{ header: string; payload: BasePaymentPayload }> {
  const account = privateKeyToAccount(PAYER_KEY);
  const now = Math.floor(Date.now() / 1000);
  const authorization = {
    from: account.address,
    to: PAY_TO,
    value: "2000",
    validAfter: String(now - 10),
    validBefore: String(now + 600),
    nonce: `0x${"ab".repeat(32)}`,
  };
  const signature = await account.signTypedData({
    domain: { name: "USD Coin", version: "2", chainId: BASE_CHAIN_ID, verifyingContract: USDC },
    types: {
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    message: {
      from: authorization.from,
      to: authorization.to as `0x${string}`,
      value: BigInt(authorization.value),
      validAfter: BigInt(authorization.validAfter),
      validBefore: BigInt(authorization.validBefore),
      nonce: authorization.nonce as `0x${string}`,
    },
  });
  const payload: BasePaymentPayload = {
    x402Version: 2,
    resource,
    accepted: { ...EXPECTED_ACCEPTS[0] },
    payload: { signature, authorization },
  };
  return { header: Buffer.from(JSON.stringify(payload)).toString("base64"), payload };
}

const answer = async () =>
  new Response(JSON.stringify({ recommendation: "allow" }), { status: 200, headers: { "content-type": "application/json" } });

test("verify と settle に渡る resource はクエリ・#・userinfo なしの同じ値。署名の欄・accepted・要件は払い手の物のまま", async () => {
  // 払い手が古い 402 から写したクエリつきの resource をそのまま送ってきた場合も、CDP には route だけを渡す。
  for (const call of CALLS) {
    const leaky = { url: "https://user:pw@vet402.com/api/v1/decision?url=https://x.example/a?secret=1#f", mimeType: "application/json" };
    const { header, payload } = await signedPayment(leaky);
    const seen: { verify?: unknown[]; settle?: unknown[] } = {};
    const res = await handleKeylessDailyOveragePayment(
      new NextRequest(call, { headers: { "PAYMENT-SIGNATURE": header } }),
      {},
      "overage:decision",
      answer,
      {
        verifyPayment: async (...args) => {
          seen.verify = args;
          return { isValid: true };
        },
        settlePayment: async (...args) => {
          seen.settle = args;
          return { kind: "settled", result: { success: true, transaction: `0x${"cd".repeat(32)}`, network: X402_NETWORK } };
        },
        recordOverage: async () => {},
      },
    );
    assert.equal(res.status, 200, call);
    assert.ok(seen.verify && seen.settle);
    const [vPay, vUrl, , vReq, vMerge] = seen.verify as [BasePaymentPayload, string, unknown, unknown, unknown];
    const [sPay, sUrl, , sReq, sMerge] = seen.settle as [BasePaymentPayload, string, unknown, unknown, unknown];
    assertNoLeak((vPay.resource as { url: string }).url, `verify payload ${call}`);
    assertNoLeak((sPay.resource as { url: string }).url, `settle payload ${call}`);
    assertNoLeak(vUrl, `verify resourceUrl ${call}`);
    assertNoLeak(sUrl, `settle resourceUrl ${call}`);
    // verify と settle は同じ resource（片方だけ切り詰めない）。
    assert.deepEqual(vPay.resource, sPay.resource);
    assert.equal(vUrl, sUrl);
    // 署名した欄と accepted は払い手が送ったまま。
    assert.deepEqual(vPay.payload, payload.payload);
    assert.deepEqual(sPay.payload, payload.payload);
    assert.deepEqual(vPay.accepted, payload.accepted);
    assert.deepEqual(sPay.accepted, payload.accepted);
    // 額・payTo・network・asset・scheme は直す前と同じ。
    assert.deepEqual(vReq, EXPECTED_ACCEPTS[0]);
    assert.deepEqual(sReq, EXPECTED_ACCEPTS[0]);
    assert.deepEqual(vMerge, { bazaar: false });
    assert.deepEqual(sMerge, { bazaar: false });
  }
});

test("払いが通らない時の 402 も resource.url は route だけ", async () => {
  const { header } = await signedPayment({ url: ROUTE });
  const res = await handleKeylessDailyOveragePayment(
    new NextRequest(CALLS[0], { headers: { "PAYMENT-SIGNATURE": header } }),
    {},
    "overage:decision",
    answer,
    {
      verifyPayment: async () => ({ isValid: false, invalidReason: "insufficient_funds" }),
      // この署名はチェーンでまだ使われていない。
      paymentResolver: createPaidCheckChainResolver(new FakeBaseChain(() => Math.floor(Date.now() / 1000))),
      settlePayment: async () => assert.fail("no settle"),
      recordOverage: async () => assert.fail("no ledger row"),
    },
  );
  assert.equal(res.status, 402);
  const body = (await res.json()) as { resource: { url: string }; accepts: unknown; error: string };
  assert.equal(body.error, "insufficient_funds");
  assertNoLeak(body.resource.url, "402 after invalid");
  assert.deepEqual(body.accepts, EXPECTED_ACCEPTS);
  assertNoLeak((decodeHeader(res.headers.get("PAYMENT-REQUIRED")) as { resource: { url: string } }).resource.url, "header after invalid");
});
