// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-agreed-terms-http.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { privateKeyToAccount } from "viem/accounts";
import {
  AGREED_TERMS_EIP712_TYPES,
  agreedTermsTypedDataDomain,
  type AgreedTermsEip712Message,
} from "@/lib/protect/agreed-terms/eip712";
import { resetProtectBridgeJwksCacheForTests } from "@/lib/protect/bridge-ready";

const saved: Record<string, string | undefined> = {};

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const k of Object.keys(saved)) delete saved[k];
  resetProtectBridgeJwksCacheForTests();
});

const BUYER = privateKeyToAccount(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);
const SELLER = privateKeyToAccount(
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
);
const PRICE = 900_000n;
const MAX_AMOUNT = 1_000_000n;
const CAPTURE = 850_000n;

async function signedBody(deadline: number = Math.floor(Date.now() / 1000) + 3600) {
  const message: AgreedTermsEip712Message = {
    paymentInfoHash: `0x${"11".repeat(32)}`,
    price: PRICE,
    declarationHash: `0x${"22".repeat(32)}`,
    deadline: BigInt(deadline),
    buyerAgent: BUYER.address,
    sellerAgreementKey: SELLER.address,
    quoteRef: `0x${"33".repeat(32)}`,
    chainId: 8453n,
  };
  const domain = agreedTermsTypedDataDomain(message.chainId);
  return {
    agreed_terms: {
      type: "agreed_terms.v1" as const,
      message: {
        paymentInfoHash: message.paymentInfoHash,
        price: message.price.toString(),
        declarationHash: message.declarationHash,
        deadline: message.deadline.toString(),
        buyerAgent: message.buyerAgent,
        sellerAgreementKey: message.sellerAgreementKey,
        quoteRef: message.quoteRef,
        chainId: message.chainId.toString(),
      },
      buyer_signature: await BUYER.signTypedData({
        domain,
        types: AGREED_TERMS_EIP712_TYPES,
        primaryType: "AgreedTerms",
        message,
      }),
      seller_signature: await SELLER.signTypedData({
        domain,
        types: AGREED_TERMS_EIP712_TYPES,
        primaryType: "AgreedTerms",
        message,
      }),
    },
    capture_amount_base: CAPTURE.toString(),
    payment_info_max_amount_base: MAX_AMOUNT.toString(),
    payment_info_hash: `0x${"11".repeat(32)}`,
    chain_id: "8453",
  };
}

function setEnv(key: string, value: string | undefined) {
  if (!(key in saved)) saved[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

test("POST /api/v1/verify-agreed-terms returns agreed_terms_disabled when flag is off", async () => {
  setEnv("PROTECT_AGREED_TERMS_ENABLED", undefined);
  const { POST } = await import("@/app/api/v1/verify-agreed-terms/route");
  const req = new NextRequest("http://localhost/api/v1/verify-agreed-terms", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": "203.0.113.9" },
    body: JSON.stringify({
      agreed_terms: {
        type: "agreed_terms.v1",
        message: {
          paymentInfoHash: "0x" + "00".repeat(32),
          price: "1",
          declarationHash: "0x" + "00".repeat(32),
          deadline: "9999999999",
          buyerAgent: "0x" + "00".repeat(20),
          sellerAgreementKey: "0x" + "11".repeat(20),
          quoteRef: "0x" + "22".repeat(32),
          chainId: "8453",
        },
        buyer_signature: "0x00",
        seller_signature: "0x00",
      },
      capture_amount_base: "1",
      payment_info_max_amount_base: "1",
    }),
  });
  const res = await POST(req);
  assert.equal(res.status, 403);
  const body = (await res.json()) as { error?: string };
  assert.equal(body.error, "agreed_terms_disabled");
});

test("protect-bridge agreed-terms-evaluate returns 404 when flag is off", async () => {
  setEnv("PROTECT_AGREED_TERMS_ENABLED", undefined);
  setEnv("PROTECT_VET402_API_KEY", "bridge-test-key");
  const { POST } = await import("@/app/api/v1/protect-bridge/agreed-terms-evaluate/route");
  const req = new NextRequest("http://localhost/api/v1/protect-bridge/agreed-terms-evaluate", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer bridge-test-key",
      "x-real-ip": "203.0.113.10",
    },
    body: "{}",
  });
  const res = await POST(req);
  assert.equal(res.status, 404);
});

test("POST /api/v1/verify-agreed-terms accepts a valid dual-signed quote when flag is on", async () => {
  setEnv("PROTECT_AGREED_TERMS_ENABLED", "true");
  const { POST } = await import("@/app/api/v1/verify-agreed-terms/route");
  const req = new NextRequest("http://localhost/api/v1/verify-agreed-terms", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": "203.0.113.11" },
    body: JSON.stringify(await signedBody()),
  });
  const res = await POST(req);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { valid?: boolean; reason_code?: string };
  assert.equal(body.valid, true);
  assert.equal(body.reason_code, "agreed_terms_valid");
});

test("POST /api/v1/verify-agreed-terms returns E_QUOTE_EXPIRED when the quote is past deadline", async () => {
  setEnv("PROTECT_AGREED_TERMS_ENABLED", "true");
  const { POST } = await import("@/app/api/v1/verify-agreed-terms/route");
  const req = new NextRequest("http://localhost/api/v1/verify-agreed-terms", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": "203.0.113.12" },
    body: JSON.stringify(await signedBody(Math.floor(Date.now() / 1000) - 1)),
  });
  const res = await POST(req);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { valid?: boolean; protect_error_code?: string };
  assert.equal(body.valid, false);
  assert.equal(body.protect_error_code, "E_QUOTE_EXPIRED");
});

test("protect-bridge agreed-terms-evaluate accepts a valid quote when flag and JWKS are on", async () => {
  setEnv("PROTECT_AGREED_TERMS_ENABLED", "true");
  setEnv("PROTECT_VET402_API_KEY", "bridge-test-key");
  setEnv(
    "PROTECT_BRIDGE_PUBLIC_JWKS",
    JSON.stringify({ keys: [{ kty: "OKP", crv: "Ed25519", x: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", kid: "t" }] }),
  );
  const { POST } = await import("@/app/api/v1/protect-bridge/agreed-terms-evaluate/route");
  const req = new NextRequest("http://localhost/api/v1/protect-bridge/agreed-terms-evaluate", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer bridge-test-key",
      "x-real-ip": "203.0.113.13",
    },
    body: JSON.stringify(await signedBody()),
  });
  const res = await POST(req);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { type?: string; valid?: boolean };
  assert.equal(body.type, "agreed_terms_evaluate.v1");
  assert.equal(body.valid, true);
});
/** Any property read on the injected DB counts as a touch, and any call fails as an unreachable DB would. */
function makeDbSpy() {
  const spy = { touches: 0 };
  const fail = () => {
    throw new Error("db spy: unreachable");
  };
  const handler: ProxyHandler<object> = {
    get() {
      spy.touches += 1;
      return new Proxy(fail, handler);
    },
    apply() {
      spy.touches += 1;
      throw new Error("db spy: unreachable");
    },
  };
  return { spy, db: new Proxy(fail, handler) };
}

function flagOffProbeRequest(): NextRequest {
  return new NextRequest("http://localhost/api/v1/verify-agreed-terms", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": "203.0.113.10" },
    body: "{}",
  });
}

test("POST /api/v1/verify-agreed-terms with flag off answers 403 before the IP limit and never touches the DB", async () => {
  const { __setDbForTests } = await import("@/lib/db/client");
  setEnv("PROTECT_AGREED_TERMS_ENABLED", undefined);
  setEnv("DATABASE_URL", "postgres://probe:probe@127.0.0.1:1/unreachable");
  const { spy, db } = makeDbSpy();
  __setDbForTests(db);
  try {
    const { POST } = await import("@/app/api/v1/verify-agreed-terms/route");
    const res = await POST(flagOffProbeRequest());
    assert.equal(res.status, 403);
    const body = (await res.json()) as { error?: string };
    assert.equal(body.error, "agreed_terms_disabled");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(spy.touches, 0);
  } finally {
    __setDbForTests(null);
  }
});

test("the DB spy above does see the IP limit when the flag is on (control for the flag-off case)", async () => {
  const { __setDbForTests } = await import("@/lib/db/client");
  setEnv("PROTECT_AGREED_TERMS_ENABLED", "true");
  setEnv("DATABASE_URL", "postgres://probe:probe@127.0.0.1:1/unreachable");
  const { spy, db } = makeDbSpy();
  __setDbForTests(db);
  try {
    const { POST } = await import("@/app/api/v1/verify-agreed-terms/route");
    const res = await POST(flagOffProbeRequest());
    assert.notEqual(res.status, 403);
    assert.ok(spy.touches > 0);
  } finally {
    __setDbForTests(null);
  }
});
