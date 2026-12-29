// paid/check に呼び手のブロック名簿（設計書 paid-check-list.design.md）。
// Run: env -u DATABASE_URL npx tsx --test --test-concurrency=1 tests/paid-check-list.test.ts
import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { privateKeyToAccount } from "viem/accounts";
import {
  PAID_CHECK_SETTLE_START_BY_MS,
  PaidCheckManualListSession,
  handlePaidCheck,
  paidCheckSellerDeps,
  runWithResolveApiKeyAttemptOverrideForPaidCheckTest,
} from "@/lib/paid-check/handler";
import { checkIpRateLimitedNextStep, mcpCheckRateLimitedNextStep } from "@/lib/api/next-step";
import { createMemoryPaymentStore } from "@/lib/payments/core/store-memory";
import { ManualListLookupSession } from "@/lib/decision/manual-list-enforce";
import { mcpDeps } from "@/lib/mcp/deps";
import { b64json, USDC, paymentRequirements, type BasePaymentPayload } from "@/lib/x402/base-usdc";

const SELLER = "https://paid-list-unit.example/x";
const BASE_PAYTO = "0x1111111111111111111111111111111111111111";
const PAY = "0x00000000000000000000000000000000000000aa";
const CDP_TEST_SECRET = "gwrAzv+S9djcR8qZOUYBHU2R899xB4LyjHEnyHjtWxhGheBgssJP6A3GwOglg5js82tCuMVU9L6sKxgJ1I0RQw==";
const payer = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const TX = `0x${"cc".repeat(32)}`;

const ENV = ["PAID_CHECK_BASE_PAYTO", "CDP_API_KEY_ID", "CDP_API_KEY_SECRET", "PROXY_HEADER_SOURCE"];
let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  for (const k of ENV) delete process.env[k];
  process.env.PAID_CHECK_BASE_PAYTO = BASE_PAYTO;
  process.env.CDP_API_KEY_ID = "test-key-id";
  process.env.CDP_API_KEY_SECRET = CDP_TEST_SECRET;
  process.env.PROXY_HEADER_SOURCE = "generic";
});

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

async function paymentHeader(nonceByte = "44"): Promise<string> {
  const now = BigInt(Math.floor(Date.now() / 1000));
  const req = paymentRequirements({ amount: "2000", payTo: BASE_PAYTO });
  const auth = {
    from: payer.address,
    to: BASE_PAYTO as `0x${string}`,
    value: "2000",
    validAfter: (now - 60n).toString(),
    validBefore: (now + 120n).toString(),
    nonce: `0x${nonceByte.repeat(32)}`,
  };
  const signature = await payer.signTypedData({
    domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC as `0x${string}` },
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
      from: auth.from,
      to: auth.to,
      value: 2000n,
      validAfter: BigInt(auth.validAfter),
      validBefore: BigInt(auth.validBefore),
      nonce: auth.nonce as `0x${string}`,
    },
  });
  return b64json({ x402Version: 2, accepted: req, payload: { signature, authorization: auth } } as BasePaymentPayload);
}

function paidReq(sig: string, extraHeaders: Record<string, string> = {}) {
  return new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`, {
    headers: { "PAYMENT-SIGNATURE": sig, ...extraHeaders },
  });
}

function facilitator() {
  let settles = 0;
  const fx = mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
    const path = new URL(typeof url === "string" ? url : url instanceof Request ? url.url : url.toString()).pathname;
    if (path.endsWith("/verify")) {
      return new Response(JSON.stringify({ isValid: true, payer: payer.address }), { status: 200 });
    }
    settles++;
    return new Response(JSON.stringify({ success: true, transaction: TX, network: "eip155:8453", payer: payer.address }), {
      status: 200,
    });
  });
  return {
    get settles() {
      return settles;
    },
    restore: () => fx.mock.restore(),
  };
}

test("handler passes the same seller deps to payment core and legacy base paths", () => {
  const src = readFileSync("src/lib/paid-check/handler.ts", "utf8");
  const buildBlock = src.slice(src.indexOf("async function paidCheckCheckDeps"), src.indexOf("export async function paidCheckSellerDeps"));
  assert.match(buildBlock, /\.\.\.mcpDeps\(\), manualListSession/);
  assert.match(src, /await paidCheckCheckDeps\(keyGate, deps\.checkSellerDeps\)/);
  assert.match(src, /sellerDeps: checkDeps/);
  assert.match(src, /check\(request, checkDeps\)/);
  assert.doesNotMatch(src, /check\(request, mcpDeps\(\)\)/);
});

test("base-core buildAnswer reads sellerDeps from payment core deps", () => {
  const src = readFileSync("src/lib/paid-check/base-core.ts", "utf8");
  assert.match(src, /const sellerDeps = c\.deps\.sellerDeps \?\? mcpDeps\(\)/);
});

test("429 next-step messages mention x402 and Authorization for own block list", () => {
  const tail = "To apply your own block list there, pay with x402 and send your API key in the Authorization header.";
  assert.ok(checkIpRateLimitedNextStep().message.endsWith(tail));
  assert.ok(mcpCheckRateLimitedNextStep().message.endsWith(tail));
});

test("valid key: BLOCK from manual list is chargeable on payment core path", async () => {
  const fx = facilitator();
  const store = createMemoryPaymentStore();
  const keyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const session = new ManualListLookupSession();
  session.seedPolicyForTest(keyId, PAY, { effective: "blacklist", visible: "blacklist", isGlobal: false });
  const block = {
    canonical_url: SELLER,
    not_in_catalog: false,
    recommendation: "BLOCK",
    reason_codes: ["operator_blacklist"],
  };
  try {
    const res = await handlePaidCheck(paidReq(await paymentHeader()), {
      paymentStore: store,
      checkSellerDeps: { ...mcpDeps(), manualListSession: session, apiKeyId: keyId },
      handleCheck: async () => new Response(JSON.stringify(block), { status: 200, headers: { "content-type": "application/json" } }),
      recordOverage: async () => {},
    });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).recommendation, "BLOCK");
    assert.equal(fx.settles, 1);
  } finally {
    fx.restore();
  }
});

test("no key no payment: still 402 unchanged", async () => {
  const res = await handlePaidCheck(new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`));
  assert.equal(res.status, 402);
});

test("rejected bearer key is 401 before the settle on the path without the payment table (2026-12-28)", async () => {
  const fx = facilitator();
  const allow = { canonical_url: SELLER, not_in_catalog: false, recommendation: "ALLOW" };
  try {
    await runWithResolveApiKeyAttemptOverrideForPaidCheckTest(
      async () => ({
        kind: "rejected",
        error: new Response(JSON.stringify({ error: "invalid_api_key" }), { status: 401 }),
      }),
      async () => {
        const res = await handlePaidCheck(paidReq(await paymentHeader("55"), { authorization: "Bearer vouch_live_not_a_key" }), {
          paymentStore: null,
          handleCheck: async () =>
            new Response(JSON.stringify(allow), { status: 200, headers: { "content-type": "application/json" } }),
          recordOverage: async () => {},
        });
        assert.equal(res.status, 401);
        assert.deepEqual([(await res.json()).charged, fx.settles], [false, 0]);
      },
    );
  } finally {
    fx.restore();
  }
});

test("manual list unreadable: core path 503 charged false before settle", async () => {
  const fx = facilitator();
  const store = createMemoryPaymentStore();
  const session = new PaidCheckManualListSession();
  session.sawUnavailable = true;
  try {
    const res = await handlePaidCheck(paidReq(await paymentHeader("66")), {
      paymentStore: store,
      checkSellerDeps: { ...mcpDeps(), manualListSession: session },
      handleCheck: async () => new Response(JSON.stringify({ error: "temporarily_unavailable" }), { status: 503 }),
      recordOverage: async () => {},
    });
    const body = await res.json();
    assert.equal(res.status, 503);
    assert.equal(body.error, "temporarily_unavailable");
    assert.equal(body.charged, false);
    assert.equal(res.headers.get("Retry-After"), "2");
    assert.equal(fx.settles, 0);
  } finally {
    fx.restore();
  }
});

const LEGACY_LIST_DOWN_MESSAGE =
  "The payment record could not be read, so vet402 cannot say whether this payment was used before. This request did not submit it. " +
  "Send the same header again in a few seconds. Do not sign a new payment.";

function assertLegacyListUnavailable(res: Response, body: Record<string, unknown>) {
  assert.equal(res.status, 503);
  assert.equal(body.error, "temporarily_unavailable");
  assert.equal(body.charged, "unknown");
  assert.equal(body.message, LEGACY_LIST_DOWN_MESSAGE);
  assert.equal(body.already_paid, undefined);
  assert.equal(res.headers.get("Retry-After"), "2");
}

test("manual list unreadable: legacy path 503 charged unknown", async () => {
  const fx = facilitator();
  const session = new PaidCheckManualListSession();
  session.sawUnavailable = true;
  try {
    const res = await handlePaidCheck(paidReq(await paymentHeader("77")), {
      paymentStore: null,
      checkSellerDeps: { ...mcpDeps(), manualListSession: session },
      handleCheck: async () => new Response(JSON.stringify({ error: "temporarily_unavailable" }), { status: 503 }),
      recordOverage: async () => {},
    });
    const body = await res.json();
    assertLegacyListUnavailable(res, body);
    assert.equal(fx.settles, 0);
  } finally {
    fx.restore();
  }
});

test("paidCheckSellerDeps uses ManualListLookupSession with resolveApiKeyAttempt", async () => {
  const keyId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  await runWithResolveApiKeyAttemptOverrideForPaidCheckTest(
    async () => ({
      kind: "valid",
      ctx: { apiKeyId: keyId, plan: "free" },
    }),
    async () => {
      const deps = await paidCheckSellerDeps(
        new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`, {
          headers: { authorization: "Bearer vouch_live_x" },
        }),
      );
      assert.ok(deps.manualListSession instanceof PaidCheckManualListSession);
    },
  );
});

test("same signature resend stays BLOCK and does not settle again", async () => {
  const fx = facilitator();
  const store = createMemoryPaymentStore();
  const block = {
    canonical_url: SELLER,
    not_in_catalog: false,
    recommendation: "BLOCK",
    reason_codes: ["operator_blacklist"],
  };
  const handleCheck = async () =>
    new Response(JSON.stringify(block), { status: 200, headers: { "content-type": "application/json" } });
  const sig = await paymentHeader("81");
  try {
    const first = await handlePaidCheck(paidReq(sig), {
      paymentStore: store,
      handleCheck,
      recordOverage: async () => {},
    });
    const second = await handlePaidCheck(paidReq(sig), {
      paymentStore: store,
      handleCheck,
      recordOverage: async () => {},
    });
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal((await second.json()).recommendation, "BLOCK");
    assert.equal(fx.settles, 1);
  } finally {
    fx.restore();
  }
});

test("unreadable already-paid resend is 503 already_paid and does not burn the resend budget", async () => {
  const fx = facilitator();
  const store = createMemoryPaymentStore();
  const allow = { canonical_url: SELLER, not_in_catalog: false, recommendation: "ALLOW" };
  const sig = await paymentHeader("82");
  const up = new PaidCheckManualListSession();
  const down = new PaidCheckManualListSession();
  down.sawUnavailable = true;
  try {
    const first = await handlePaidCheck(paidReq(sig), {
      paymentStore: store,
      checkSellerDeps: { ...mcpDeps(), manualListSession: up },
      handleCheck: async () =>
        new Response(JSON.stringify(allow), { status: 200, headers: { "content-type": "application/json" } }),
      recordOverage: async () => {},
    });
    assert.equal(first.status, 200);
    for (let i = 0; i < 20; i++) {
      const again = await handlePaidCheck(paidReq(sig), {
        paymentStore: store,
        checkSellerDeps: { ...mcpDeps(), manualListSession: down },
        handleCheck: async () =>
          new Response(JSON.stringify({ error: "temporarily_unavailable" }), { status: 503 }),
        recordOverage: async () => {},
      });
      const body = await again.json();
      assert.equal(again.status, 503);
      assert.equal(body.error, "temporarily_unavailable");
      assert.equal(body.charged, false);
      assert.equal(body.already_paid, true);
      assert.equal(body.message, "Send the same header again in a few seconds. Do not sign a new payment.");
      assert.equal(again.headers.get("Retry-After"), "2");
    }
    const after = await handlePaidCheck(paidReq(sig), {
      paymentStore: store,
      checkSellerDeps: { ...mcpDeps(), manualListSession: up },
      handleCheck: async () =>
        new Response(JSON.stringify(allow), { status: 200, headers: { "content-type": "application/json" } }),
      recordOverage: async () => {},
    });
    assert.equal(after.status, 200);
    assert.equal(fx.settles, 1);
  } finally {
    fx.restore();
  }
});

test("legacy path list unreadable resend after settle matches first payment", async () => {
  const fx = facilitator();
  const allow = { canonical_url: SELLER, not_in_catalog: false, recommendation: "ALLOW" };
  const sig = await paymentHeader("83");
  const up = new PaidCheckManualListSession();
  const down = new PaidCheckManualListSession();
  down.sawUnavailable = true;
  const listDownCheck = async () =>
    new Response(JSON.stringify({ error: "temporarily_unavailable" }), { status: 503 });
  try {
    const firstTime = await handlePaidCheck(paidReq(sig), {
      paymentStore: null,
      checkSellerDeps: { ...mcpDeps(), manualListSession: down },
      handleCheck: listDownCheck,
      recordOverage: async () => {},
    });
    const firstBody = await firstTime.json();
    assertLegacyListUnavailable(firstTime, firstBody);
    assert.equal(fx.settles, 0);

    await handlePaidCheck(paidReq(sig), {
      paymentStore: null,
      checkSellerDeps: { ...mcpDeps(), manualListSession: up },
      handleCheck: async () =>
        new Response(JSON.stringify(allow), { status: 200, headers: { "content-type": "application/json" } }),
      recordOverage: async () => {},
    });
    assert.equal(fx.settles, 1);

    const replay = await handlePaidCheck(paidReq(sig), {
      paymentStore: null,
      checkSellerDeps: { ...mcpDeps(), manualListSession: down },
      handleCheck: listDownCheck,
      recordOverage: async () => {},
    });
    const replayBody = await replay.json();
    assertLegacyListUnavailable(replay, replayBody);
    assert.equal(JSON.stringify(replayBody), JSON.stringify(firstBody));
    assert.equal(fx.settles, 1);
  } finally {
    fx.restore();
  }
});

test("legacy path pre-broadcast settle failure still allows the same signature to settle again", async () => {
  const fx = facilitator();
  const allow = { canonical_url: SELLER, not_in_catalog: false, recommendation: "ALLOW" };
  const sig = await paymentHeader("88");
  const session = new PaidCheckManualListSession();
  try {
    const failed = await handlePaidCheck(paidReq(sig), {
      paymentStore: null as null,
      checkSellerDeps: { ...mcpDeps(), manualListSession: session },
      handleCheck: async () =>
        new Response(JSON.stringify(allow), { status: 200, headers: { "content-type": "application/json" } }),
      recordOverage: async () => {},
      settlePayment: async () =>
        ({ kind: "failed", result: { success: false, errorReason: "insufficient_funds", transaction: "" } }) as const,
    });
    assert.equal(failed.status, 402);
    assert.equal(fx.settles, 0);
    const ok = await handlePaidCheck(paidReq(sig), {
      paymentStore: null,
      checkSellerDeps: { ...mcpDeps(), manualListSession: session },
      handleCheck: async () =>
        new Response(JSON.stringify(allow), { status: 200, headers: { "content-type": "application/json" } }),
      recordOverage: async () => {},
    });
    assert.equal(ok.status, 200);
    assert.equal(fx.settles, 1);
  } finally {
    fx.restore();
  }
});

test("legacy path thrown settle propagates and list-unreadable resend is charged unknown", async () => {
  const fx = facilitator();
  const allow = { canonical_url: SELLER, not_in_catalog: false, recommendation: "ALLOW" };
  const sig = await paymentHeader("89");
  const up = new PaidCheckManualListSession();
  const down = new PaidCheckManualListSession();
  down.sawUnavailable = true;
  try {
    await assert.rejects(
      () =>
        handlePaidCheck(paidReq(sig), {
          paymentStore: null,
          checkSellerDeps: { ...mcpDeps(), manualListSession: up },
          handleCheck: async () =>
            new Response(JSON.stringify(allow), { status: 200, headers: { "content-type": "application/json" } }),
          recordOverage: async () => {},
          settlePayment: async () => {
            throw new Error("facilitator down");
          },
        }),
      (err: unknown) => err instanceof Error && err.message === "facilitator down",
    );
    const again = await handlePaidCheck(paidReq(sig), {
      paymentStore: null,
      checkSellerDeps: { ...mcpDeps(), manualListSession: down },
      handleCheck: async () =>
        new Response(JSON.stringify({ error: "temporarily_unavailable" }), { status: 503 }),
      recordOverage: async () => {},
    });
    const body = await again.json();
    assertLegacyListUnavailable(again, body);
    assert.equal(fx.settles, 0);
  } finally {
    fx.restore();
  }
});

test("legacy path too_slow_retry then list-unreadable resend is charged unknown", async () => {
  const allow = { canonical_url: SELLER, not_in_catalog: false, recommendation: "ALLOW" };
  const sig = await paymentHeader("8a");
  const up = new PaidCheckManualListSession();
  const down = new PaidCheckManualListSession();
  down.sawUnavailable = true;
  let tick = 0;
  const t0 = 1_700_000_000_000;
  const nowMs = () => {
    tick += 1;
    return tick === 1 ? t0 : t0 + PAID_CHECK_SETTLE_START_BY_MS + 1;
  };
  const fx = facilitator();
  try {
    const slow = await handlePaidCheck(
      paidReq(sig),
      {
        paymentStore: null,
        checkSellerDeps: { ...mcpDeps(), manualListSession: up },
        handleCheck: async () =>
          new Response(JSON.stringify(allow), { status: 200, headers: { "content-type": "application/json" } }),
        recordOverage: async () => {},
      },
      { nowMs },
    );
    assert.equal(slow.status, 503);
    assert.equal((await slow.json()).error, "too_slow_retry");
    assert.equal(fx.settles, 0);
    const again = await handlePaidCheck(
      paidReq(sig),
      {
        paymentStore: null,
        checkSellerDeps: { ...mcpDeps(), manualListSession: down },
        handleCheck: async () =>
          new Response(JSON.stringify({ error: "temporarily_unavailable" }), { status: 503 }),
        recordOverage: async () => {},
      },
      { nowMs: () => t0 + PAID_CHECK_SETTLE_START_BY_MS + 2 },
    );
    const body = await again.json();
    assertLegacyListUnavailable(again, body);
  } finally {
    fx.restore();
  }
});

test("legacy base path does not keep in-process payment memory", () => {
  const src = readFileSync("src/lib/paid-check/handler.ts", "utf8");
  assert.doesNotMatch(src, /legacyPathPaymentHint/);
  assert.doesNotMatch(src, /rememberLegacyPayment/);
  assert.doesNotMatch(src, /LEGACY_PATH_HINT_MAX/);
});

test("two concurrent first payments while the list is unreadable settle zero times", async () => {
  const fx = facilitator();
  const store = createMemoryPaymentStore();
  const down = new PaidCheckManualListSession();
  down.sawUnavailable = true;
  const deps = {
    paymentStore: store,
    checkSellerDeps: { ...mcpDeps(), manualListSession: down },
    handleCheck: async () =>
      new Response(JSON.stringify({ error: "temporarily_unavailable" }), { status: 503 }),
    recordOverage: async () => {},
  };
  try {
    const sig = await paymentHeader("84");
    const [a, b] = await Promise.all([handlePaidCheck(paidReq(sig), deps), handlePaidCheck(paidReq(sig), deps)]);
    for (const res of [a, b]) {
      const body = await res.json();
      assert.equal(res.status, 503);
      assert.equal(body.charged, false);
      assert.equal(body.already_paid, undefined);
    }
    assert.equal(fx.settles, 0);
  } finally {
    fx.restore();
  }
});

test("valid key and no payment is 402 with the same body as no key", async () => {
  const url = `https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`;
  await runWithResolveApiKeyAttemptOverrideForPaidCheckTest(
    async () => ({
      kind: "valid",
      ctx: { apiKeyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", plan: "free" },
    }),
    async () => {
      const withKey = await handlePaidCheck(
        new NextRequest(url, { headers: { authorization: "Bearer vouch_live_x" } }),
      );
      const noKey = await runWithResolveApiKeyAttemptOverrideForPaidCheckTest(async () => ({ kind: "none" }), async () =>
        handlePaidCheck(new NextRequest(url)),
      );
      assert.equal(withKey.status, 402);
      assert.equal(noKey.status, 402);
      assert.equal(JSON.stringify(await withKey.json()), JSON.stringify(await noKey.json()));
    },
  );
});

test("Authorization Payment without a signature stays 402 and does not resolve a key", async () => {
  let seen = 0;
  await runWithResolveApiKeyAttemptOverrideForPaidCheckTest(async () => {
    seen += 1;
    return { kind: "none" };
  }, async () => {
    const res = await handlePaidCheck(
      new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`, {
        headers: { authorization: "Payment abc" },
      }),
    );
    assert.equal(res.status, 402);
    assert.equal(seen, 0);
  });
});