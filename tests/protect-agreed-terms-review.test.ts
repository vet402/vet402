// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-agreed-terms-review.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { privateKeyToAccount } from "viem/accounts";
import {
  AGREED_TERMS_EIP712_TYPES,
  agreedTermsTypedDataDomain,
  type AgreedTermsEip712Message,
} from "@/lib/protect/agreed-terms/eip712";
import { verifyAgreedTermsCapture } from "@/lib/protect/agreed-terms/verify";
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

function setEnv(key: string, value: string | undefined) {
  if (!(key in saved)) saved[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

const BUYER = privateKeyToAccount(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);
const SELLER = privateKeyToAccount(
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
);
const PAYMENT_HASH = `0x${"11".repeat(32)}` as const;
const PRICE = 900_000n;
const MAX_AMOUNT = 1_000_000n;
const CAPTURE = 850_000n;
const BRIDGE_KEY = "bridge-test-key";
const JWKS = JSON.stringify({
  keys: [{ kty: "OKP", crv: "Ed25519", x: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", kid: "t" }],
});

async function signedTerms(deadline: number, chainId: bigint = 8453n) {
  const message: AgreedTermsEip712Message = {
    paymentInfoHash: PAYMENT_HASH,
    price: PRICE,
    declarationHash: `0x${"22".repeat(32)}`,
    deadline: BigInt(deadline),
    buyerAgent: BUYER.address,
    sellerAgreementKey: SELLER.address,
    quoteRef: `0x${"33".repeat(32)}`,
    chainId,
  };
  const domain = agreedTermsTypedDataDomain(message.chainId);
  return {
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
  };
}

async function publicBody(deadline: number) {
  return {
    agreed_terms: await signedTerms(deadline),
    capture_amount_base: CAPTURE.toString(),
    payment_info_max_amount_base: MAX_AMOUNT.toString(),
    payment_info_hash: PAYMENT_HASH,
  };
}

function parseMcpBody(ct: string, text: string): Record<string, unknown> {
  if (ct.includes("text/event-stream")) {
    const line = text.split("\n").find((l) => l.startsWith("data:"));
    return JSON.parse(line!.slice(5)) as Record<string, unknown>;
  }
  return JSON.parse(text) as Record<string, unknown>;
}

test("review high 1: public POST with now_unix is 400", async () => {
  setEnv("PROTECT_AGREED_TERMS_ENABLED", "true");
  const { POST } = await import("@/app/api/v1/verify-agreed-terms/route");
  const body = { ...(await publicBody(Math.floor(Date.now() / 1000) + 3600)), now_unix: 50 };
  const res = await POST(
    new NextRequest("http://localhost/api/v1/verify-agreed-terms", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "203.0.113.40" },
      body: JSON.stringify(body),
    }),
  );
  assert.equal(res.status, 400);
});

test("review high 1: bridge POST with now_unix is 400", async () => {
  setEnv("PROTECT_AGREED_TERMS_ENABLED", "true");
  setEnv("PROTECT_VET402_API_KEY", BRIDGE_KEY);
  setEnv("PROTECT_BRIDGE_PUBLIC_JWKS", JWKS);
  const { POST } = await import("@/app/api/v1/protect-bridge/agreed-terms-evaluate/route");
  const body = { ...(await publicBody(Math.floor(Date.now() / 1000) + 3600)), now_unix: 50 };
  const res = await POST(
    new NextRequest("http://localhost/api/v1/protect-bridge/agreed-terms-evaluate", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${BRIDGE_KEY}`,
        "x-real-ip": "203.0.113.41",
      },
      body: JSON.stringify(body),
    }),
  );
  assert.equal(res.status, 400);
});

test("review high 1: MCP verify_agreed_terms rejects now_unix", async () => {
  setEnv("PROTECT_AGREED_TERMS_ENABLED", "true");
  setEnv("PROXY_HEADER_SOURCE", "generic");
  const { POST } = await import("@/app/api/mcp/route");
  const args = { ...(await publicBody(Math.floor(Date.now() / 1000) + 3600)), now_unix: 50 };
  const res = await POST(
    new NextRequest("http://localhost:3000/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        "x-real-ip": "203.0.113.42",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 9,
        method: "tools/call",
        params: { name: "verify_agreed_terms", arguments: args },
      }),
    }),
  );
  const text = await res.text();
  const json = parseMcpBody(res.headers.get("content-type") ?? "", text);
  const result = json.result as { isError?: boolean; structuredContent?: { valid?: boolean } } | undefined;
  const rejected =
    res.status === 400 ||
    result?.isError === true ||
    (json.error !== undefined && json.error !== null);
  assert.equal(rejected, true);
  assert.notEqual(result?.structuredContent?.valid, true);
});

test("review high 1: expired quote cannot be revived by caller now_unix, including a 2099 clock", async () => {
  setEnv("PROTECT_AGREED_TERMS_ENABLED", "true");
  const { POST } = await import("@/app/api/v1/verify-agreed-terms/route");
  const expired = await publicBody(100);
  const revived = await POST(
    new NextRequest("http://localhost/api/v1/verify-agreed-terms", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "203.0.113.43" },
      body: JSON.stringify({ ...expired, now_unix: 50 }),
    }),
  );
  assert.equal(revived.status, 400);

  const farFutureClock = await POST(
    new NextRequest("http://localhost/api/v1/verify-agreed-terms", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "203.0.113.44" },
      body: JSON.stringify({ ...expired, now_unix: 4_102_444_800 }),
    }),
  );
  assert.equal(farFutureClock.status, 400);

  const serverClock = await POST(
    new NextRequest("http://localhost/api/v1/verify-agreed-terms", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "203.0.113.45" },
      body: JSON.stringify(expired),
    }),
  );
  assert.equal(serverClock.status, 200);
  const out = (await serverClock.json()) as { valid?: boolean; reason_code?: string; protect_error_code?: string };
  assert.equal(out.valid, false);
  assert.equal(out.reason_code, "agreed_terms_expired");
  assert.equal(out.protect_error_code, "E_QUOTE_EXPIRED");
});

test("review mid 2: missing payment_info_hash is valid false", async () => {
  const terms = await signedTerms(1_700_000_000 + 3600);
  const out = await verifyAgreedTermsCapture({
    terms,
    capture_amount_base: CAPTURE,
    payment_info_max_amount_base: MAX_AMOUNT,
    now_unix: 1_700_000_000,
  });
  assert.equal(out.valid, false);
  assert.equal(out.reason_code, "agreed_terms_malformed");
});

test("review mid 2: public POST without payment_info_hash is not valid true", async () => {
  setEnv("PROTECT_AGREED_TERMS_ENABLED", "true");
  const { POST } = await import("@/app/api/v1/verify-agreed-terms/route");
  const body = await publicBody(Math.floor(Date.now() / 1000) + 3600);
  const { payment_info_hash: _omit, ...withoutHash } = body;
  const res = await POST(
    new NextRequest("http://localhost/api/v1/verify-agreed-terms", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "203.0.113.46" },
      body: JSON.stringify(withoutHash),
    }),
  );
  assert.equal(res.status, 200);
  const json = (await res.json()) as { valid?: boolean; reason_code?: string };
  assert.equal(json.valid, false);
  assert.equal(json.reason_code, "agreed_terms_malformed");
});

test("review high 1: internal verifier still accepts a frozen now_unix argument", async () => {
  const terms = await signedTerms(1_700_000_000 + 3600);
  const out = await verifyAgreedTermsCapture({
    terms,
    capture_amount_base: CAPTURE,
    payment_info_max_amount_base: MAX_AMOUNT,
    payment_info_hash: PAYMENT_HASH,
    now_unix: 1_700_000_000,
  });
  assert.equal(out.valid, true);
  assert.equal(out.reason_code, "agreed_terms_valid");
});
