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
import { AGREED_TERMS_PROTECT_ERROR_CODES, AGREED_TERMS_REASON_CODES } from "@/lib/protect/agreed-terms/types";
import { resetProtectBridgeJwksCacheForTests } from "@/lib/protect/bridge-ready";
import { readFileSync } from "node:fs";
import { join } from "node:path";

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
    chain_id: "8453",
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

test("review mid 3: signed chainId 1 against capture chain 8453 is agreed_terms_chain_mismatch", async () => {
  const terms = await signedTerms(1_700_000_000 + 3600, 1n);
  const out = await verifyAgreedTermsCapture({
    terms,
    capture_amount_base: CAPTURE,
    payment_info_max_amount_base: MAX_AMOUNT,
    payment_info_hash: PAYMENT_HASH,
    chain_id: "8453",
    now_unix: 1_700_000_000,
  });
  assert.equal(out.valid, false);
  assert.equal(out.reason_code, "agreed_terms_chain_mismatch");
});

test("review mid 3: public POST with signed chainId different from chain_id is chain mismatch", async () => {
  setEnv("PROTECT_AGREED_TERMS_ENABLED", "true");
  const { POST } = await import("@/app/api/v1/verify-agreed-terms/route");
  const body = {
    agreed_terms: await signedTerms(Math.floor(Date.now() / 1000) + 3600, 1n),
    capture_amount_base: CAPTURE.toString(),
    payment_info_max_amount_base: MAX_AMOUNT.toString(),
    payment_info_hash: PAYMENT_HASH,
    chain_id: "8453",
  };
  const res = await POST(
    new NextRequest("http://localhost/api/v1/verify-agreed-terms", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "203.0.113.47" },
      body: JSON.stringify(body),
    }),
  );
  assert.equal(res.status, 200);
  const json = (await res.json()) as { valid?: boolean; reason_code?: string };
  assert.equal(json.valid, false);
  assert.equal(json.reason_code, "agreed_terms_chain_mismatch");
});

test("review high 1: internal verifier still accepts a frozen now_unix argument", async () => {
  const terms = await signedTerms(1_700_000_000 + 3600);
  const out = await verifyAgreedTermsCapture({
    terms,
    capture_amount_base: CAPTURE,
    payment_info_max_amount_base: MAX_AMOUNT,
    payment_info_hash: PAYMENT_HASH,
    chain_id: "8453",
    now_unix: 1_700_000_000,
  });
  assert.equal(out.valid, true);
  assert.equal(out.reason_code, "agreed_terms_valid");
});

function badChecksumAddress(addr: string): string {
  const hex = addr.slice(2);
  for (let i = 0; i < hex.length; i++) {
    const c = hex[i]!;
    if (/[a-f]/.test(c)) return `0x${hex.slice(0, i)}${c.toUpperCase()}${hex.slice(i + 1)}`;
    if (/[A-F]/.test(c)) return `0x${hex.slice(0, i)}${c.toLowerCase()}${hex.slice(i + 1)}`;
  }
  throw new Error("address has no checksum letter to flip");
}

test("review low 5: bad EIP-55 checksum is 400, not 503", async () => {
  setEnv("PROTECT_AGREED_TERMS_ENABLED", "true");
  const { POST } = await import("@/app/api/v1/verify-agreed-terms/route");
  const body = await publicBody(Math.floor(Date.now() / 1000) + 3600);
  body.agreed_terms.message.buyerAgent = badChecksumAddress(
    body.agreed_terms.message.buyerAgent,
  ) as typeof body.agreed_terms.message.buyerAgent;
  const res = await POST(
    new NextRequest("http://localhost/api/v1/verify-agreed-terms", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "203.0.113.50" },
      body: JSON.stringify(body),
    }),
  );
  assert.equal(res.status, 400);
  assert.notEqual(res.status, 503);
  const json = (await res.json()) as { error?: string; retryable?: boolean };
  assert.equal(json.error, "invalid_request");
  if ("retryable" in json) assert.equal(json.retryable, false);
});

test("review low 6: flag-off bridge does not reveal enablement before auth", async () => {
  setEnv("PROTECT_AGREED_TERMS_ENABLED", undefined);
  setEnv("PROTECT_VET402_API_KEY", BRIDGE_KEY);
  const { POST } = await import("@/app/api/v1/protect-bridge/agreed-terms-evaluate/route");
  const noKey = await POST(
    new NextRequest("http://localhost/api/v1/protect-bridge/agreed-terms-evaluate", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "203.0.113.51" },
      body: "{}",
    }),
  );
  const withKey = await POST(
    new NextRequest("http://localhost/api/v1/protect-bridge/agreed-terms-evaluate", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${BRIDGE_KEY}`,
        "x-real-ip": "203.0.113.52",
      },
      body: "{}",
    }),
  );
  assert.equal(noKey.status, 404);
  assert.equal(withKey.status, 404);
  const noKeyText = await noKey.text();
  const withKeyText = await withKey.text();
  assert.equal(noKeyText, withKeyText);
  assert.equal(noKeyText.includes("not enabled"), false);
  assert.equal(noKeyText.includes("E_BRIDGE_UNAVAILABLE"), false);
  assert.equal(noKeyText.includes("E_UNAUTHORIZED"), false);
});

test("review mid 1: flag-on bridge auth failure is identical whether JWKS is empty or present", async () => {
  setEnv("PROTECT_AGREED_TERMS_ENABLED", "true");
  setEnv("PROTECT_VET402_API_KEY", BRIDGE_KEY);
  const { POST } = await import("@/app/api/v1/protect-bridge/agreed-terms-evaluate/route");

  async function post(auth: string | undefined, ip: string) {
    const headers: Record<string, string> = { "content-type": "application/json", "x-real-ip": ip };
    if (auth) headers.authorization = `Bearer ${auth}`;
    const res = await POST(
      new NextRequest("http://localhost/api/v1/protect-bridge/agreed-terms-evaluate", {
        method: "POST",
        headers,
        body: "{}",
      }),
    );
    return { status: res.status, body: await res.text() };
  }

  setEnv("PROTECT_BRIDGE_PUBLIC_JWKS", undefined);
  const noKeyEmpty = await post(undefined, "203.0.113.61");
  const badKeyEmpty = await post("wrong-key", "203.0.113.62");

  setEnv("PROTECT_BRIDGE_PUBLIC_JWKS", JWKS);
  const noKeyJwks = await post(undefined, "203.0.113.63");
  const badKeyJwks = await post("wrong-key", "203.0.113.64");

  assert.equal(noKeyEmpty.status, 401);
  assert.equal(badKeyEmpty.status, 401);
  assert.equal(noKeyEmpty.status, noKeyJwks.status);
  assert.equal(badKeyEmpty.status, badKeyJwks.status);
  assert.equal(noKeyEmpty.body, noKeyJwks.body);
  assert.equal(badKeyEmpty.body, badKeyJwks.body);
  assert.equal(noKeyEmpty.body.includes("E_BRIDGE_UNAVAILABLE"), false);
  assert.equal(noKeyEmpty.body.includes("not enabled"), false);
  assert.equal(noKeyEmpty.body.includes("JWKS"), false);
});

test("review mid 1: after auth, empty JWKS is a temporary failure with a reason", async () => {
  setEnv("PROTECT_AGREED_TERMS_ENABLED", "true");
  setEnv("PROTECT_VET402_API_KEY", BRIDGE_KEY);
  setEnv("PROTECT_BRIDGE_PUBLIC_JWKS", JSON.stringify({ keys: [] }));
  const { POST } = await import("@/app/api/v1/protect-bridge/agreed-terms-evaluate/route");
  const res = await POST(
    new NextRequest("http://localhost/api/v1/protect-bridge/agreed-terms-evaluate", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${BRIDGE_KEY}`,
        "x-real-ip": "203.0.113.65",
      },
      body: "{}",
    }),
  );
  assert.equal(res.status, 503);
  const json = (await res.json()) as { code?: string; message?: string };
  assert.equal(json.code, "E_BRIDGE_UNAVAILABLE");
  assert.equal(typeof json.message, "string");
  assert.ok((json.message ?? "").length > 0);
  assert.equal((json.message ?? "").includes("not enabled"), false);
});

test("review mid 4: public POST body over 64 KiB is 413", async () => {
  setEnv("PROTECT_AGREED_TERMS_ENABLED", "true");
  const { POST } = await import("@/app/api/v1/verify-agreed-terms/route");
  const huge = "9".repeat(70_000);
  const res = await POST(
    new NextRequest("http://localhost/api/v1/verify-agreed-terms", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "203.0.113.49" },
      body: JSON.stringify({ capture_amount_base: huge }),
    }),
  );
  assert.equal(res.status, 413);
});

test("review mid 3: public reason_code list equals the codes implementation can return", async () => {
  const io = JSON.parse(
    readFileSync(join(process.cwd(), "public/schemas/verify_agreed_terms_io.v1.json"), "utf8"),
  ) as { properties: { response: { properties: { reason_code: { enum: string[] } } } } };
  const publicCodes = [...io.properties.response.properties.reason_code.enum].sort();
  const listed = [...AGREED_TERMS_REASON_CODES].sort();
  assert.deepEqual(publicCodes, listed);

  const now = 1_700_000_000;
  const base = {
    capture_amount_base: CAPTURE,
    payment_info_max_amount_base: MAX_AMOUNT,
    payment_info_hash: PAYMENT_HASH,
    chain_id: "8453",
    now_unix: now,
  };
  const validTerms = await signedTerms(now + 3600);
  const produced = new Set<string>();

  produced.add((await verifyAgreedTermsCapture({ ...base, terms: validTerms })).reason_code);
  produced.add(
    (await verifyAgreedTermsCapture({ ...base, terms: await signedTerms(now - 1) })).reason_code,
  );
  produced.add(
    (
      await verifyAgreedTermsCapture({
        ...base,
        terms: validTerms,
        capture_amount_base: PRICE + 1n,
      })
    ).reason_code,
  );
  produced.add(
    (
      await verifyAgreedTermsCapture({
        ...base,
        terms: await signedTerms(now + 3600),
        payment_info_max_amount_base: PRICE - 1n,
      })
    ).reason_code,
  );
  produced.add(
    (
      await verifyAgreedTermsCapture({
        ...base,
        terms: validTerms,
        payment_info_hash: `0x${"ff".repeat(32)}`,
      })
    ).reason_code,
  );
  produced.add(
    (await verifyAgreedTermsCapture({ ...base, terms: await signedTerms(now + 3600, 1n) })).reason_code,
  );
  produced.add(
    (
      await verifyAgreedTermsCapture({
        ...base,
        terms: { ...validTerms, type: "agreed_terms.v0" as "agreed_terms.v1" },
      })
    ).reason_code,
  );

  const otherBuyer = privateKeyToAccount(
    "0x59c6995e998f97a5a004497654fba5d805eecdea0bf408aa7e3e0aa7c9d4cf26",
  );
  const buyerBad = await signedTerms(now + 3600);
  const buyerMsg: AgreedTermsEip712Message = {
    paymentInfoHash: PAYMENT_HASH,
    price: PRICE,
    declarationHash: `0x${"22".repeat(32)}`,
    deadline: BigInt(now + 3600),
    buyerAgent: BUYER.address,
    sellerAgreementKey: SELLER.address,
    quoteRef: `0x${"33".repeat(32)}`,
    chainId: 8453n,
  };
  buyerBad.buyer_signature = await otherBuyer.signTypedData({
    domain: agreedTermsTypedDataDomain(8453n),
    types: AGREED_TERMS_EIP712_TYPES,
    primaryType: "AgreedTerms",
    message: buyerMsg,
  });
  produced.add((await verifyAgreedTermsCapture({ ...base, terms: buyerBad })).reason_code);

  const otherSeller = privateKeyToAccount(
    "0xdf57089febbacf7ba9bcbe9a4da8e72a658af66420347a19a780eca598f8627f",
  );
  const sellerBad = await signedTerms(now + 3600);
  sellerBad.seller_signature = await otherSeller.signTypedData({
    domain: agreedTermsTypedDataDomain(8453n),
    types: AGREED_TERMS_EIP712_TYPES,
    primaryType: "AgreedTerms",
    message: buyerMsg,
  });
  produced.add((await verifyAgreedTermsCapture({ ...base, terms: sellerBad })).reason_code);

  setEnv("PROTECT_AGREED_TERMS_ENABLED", undefined);
  const { POST } = await import("@/app/api/v1/verify-agreed-terms/route");
  const disabled = await POST(
    new NextRequest("http://localhost/api/v1/verify-agreed-terms", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "203.0.113.48" },
      body: JSON.stringify({}),
    }),
  );
  assert.equal(disabled.status, 403);
  const disabledBody = (await disabled.json()) as { error?: string };
  produced.add(disabledBody.error ?? "");

  assert.deepEqual([...produced].sort(), publicCodes);
});

test("review low 1: capture above signed price uses E_CAPTURE_BOUNDS, not E_BAD_REQUEST", async () => {
  const terms = await signedTerms(1_700_000_000 + 3600);
  const out = await verifyAgreedTermsCapture({
    terms,
    capture_amount_base: PRICE + 1n,
    payment_info_max_amount_base: MAX_AMOUNT,
    payment_info_hash: PAYMENT_HASH,
    chain_id: "8453",
    now_unix: 1_700_000_000,
  });
  assert.equal(out.valid, false);
  assert.equal(out.reason_code, "agreed_terms_capture_exceeds_price");
  assert.equal(out.protect_error_code, "E_CAPTURE_BOUNDS");
  assert.notEqual(out.protect_error_code, "E_BAD_REQUEST");
});

test("review low 1: price above payment max uses E_CAPTURE_BOUNDS, not E_BAD_REQUEST", async () => {
  const terms = await signedTerms(1_700_000_000 + 3600);
  const out = await verifyAgreedTermsCapture({
    terms,
    capture_amount_base: CAPTURE,
    payment_info_max_amount_base: PRICE - 1n,
    payment_info_hash: PAYMENT_HASH,
    chain_id: "8453",
    now_unix: 1_700_000_000,
  });
  assert.equal(out.valid, false);
  assert.equal(out.reason_code, "agreed_terms_price_exceeds_max");
  assert.equal(out.protect_error_code, "E_CAPTURE_BOUNDS");
  assert.notEqual(out.protect_error_code, "E_BAD_REQUEST");
});

test("review low 1: public POST schema failure stays E_BAD_REQUEST on the bridge", async () => {
  setEnv("PROTECT_AGREED_TERMS_ENABLED", "true");
  setEnv("PROTECT_VET402_API_KEY", BRIDGE_KEY);
  setEnv("PROTECT_BRIDGE_PUBLIC_JWKS", JWKS);
  const { POST } = await import("@/app/api/v1/protect-bridge/agreed-terms-evaluate/route");
  const res = await POST(
    new NextRequest("http://localhost/api/v1/protect-bridge/agreed-terms-evaluate", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${BRIDGE_KEY}`,
        "x-real-ip": "203.0.113.71",
      },
      body: "{}",
    }),
  );
  assert.equal(res.status, 400);
  const json = (await res.json()) as { code?: string };
  assert.equal(json.code, "E_BAD_REQUEST");
});

test("review low 1: public protect_error_code list equals the codes implementation can return", async () => {
  const io = JSON.parse(
    readFileSync(join(process.cwd(), "public/schemas/verify_agreed_terms_io.v1.json"), "utf8"),
  ) as { properties: { response: { properties: { protect_error_code: { enum: Array<string | null> } } } } };
  const publicCodes = [...io.properties.response.properties.protect_error_code.enum].map(String).sort();
  const listed = [...AGREED_TERMS_PROTECT_ERROR_CODES].map(String).sort();
  assert.deepEqual(publicCodes, listed);
  assert.equal(listed.includes("E_CAPTURE_BOUNDS"), true);
  assert.equal(listed.includes("SPEC_GAP"), false);
  assert.equal(listed.includes("E_BAD_REQUEST"), false);
  for (const code of listed) {
    if (code === "null") continue;
    assert.match(code, /^E_[A-Z0-9_]{2,46}$/);
  }

  const now = 1_700_000_000;
  const base = {
    capture_amount_base: CAPTURE,
    payment_info_max_amount_base: MAX_AMOUNT,
    payment_info_hash: PAYMENT_HASH,
    chain_id: "8453",
    now_unix: now,
  };
  const validTerms = await signedTerms(now + 3600);
  const produced = new Set<string>();
  produced.add(String((await verifyAgreedTermsCapture({ ...base, terms: validTerms })).protect_error_code));
  produced.add(String((await verifyAgreedTermsCapture({ ...base, terms: await signedTerms(now - 1) })).protect_error_code));
  produced.add(
    String(
      (
        await verifyAgreedTermsCapture({
          ...base,
          terms: validTerms,
          capture_amount_base: PRICE + 1n,
        })
      ).protect_error_code,
    ),
  );
  produced.add(
    String(
      (
        await verifyAgreedTermsCapture({
          ...base,
          terms: validTerms,
          payment_info_max_amount_base: PRICE - 1n,
        })
      ).protect_error_code,
    ),
  );

  const otherBuyer = privateKeyToAccount(
    "0x59c6995e998f97a5a004497654fba5d805eecdea0bf408aa7e3e0aa7c9d4cf26",
  );
  const buyerBad = await signedTerms(now + 3600);
  const buyerMsg: AgreedTermsEip712Message = {
    paymentInfoHash: PAYMENT_HASH,
    price: PRICE,
    declarationHash: `0x${"22".repeat(32)}`,
    deadline: BigInt(now + 3600),
    buyerAgent: BUYER.address,
    sellerAgreementKey: SELLER.address,
    quoteRef: `0x${"33".repeat(32)}`,
    chainId: 8453n,
  };
  buyerBad.buyer_signature = await otherBuyer.signTypedData({
    domain: agreedTermsTypedDataDomain(8453n),
    types: AGREED_TERMS_EIP712_TYPES,
    primaryType: "AgreedTerms",
    message: buyerMsg,
  });
  produced.add(String((await verifyAgreedTermsCapture({ ...base, terms: buyerBad })).protect_error_code));

  assert.deepEqual([...produced].sort(), publicCodes);
});

function unsignedEvaluateBody(opts: {
  deadline: string;
  capture: string;
  price?: string;
  max?: string;
}) {
  const price = opts.price ?? "100";
  return {
    agreed_terms: {
      type: "agreed_terms.v1" as const,
      message: {
        paymentInfoHash: PAYMENT_HASH,
        price,
        declarationHash: `0x${"22".repeat(32)}`,
        deadline: opts.deadline,
        buyerAgent: BUYER.address,
        sellerAgreementKey: SELLER.address,
        quoteRef: `0x${"33".repeat(32)}`,
        chainId: "8453",
      },
      buyer_signature: "0x11",
      seller_signature: "0x22",
    },
    capture_amount_base: opts.capture,
    payment_info_max_amount_base: opts.max ?? price,
    payment_info_hash: PAYMENT_HASH,
    chain_id: "8453",
  };
}

test("review mid 1 r_d: unsigned deadline 1 returns E_SIGNATURE, not E_QUOTE_EXPIRED", async () => {
  setEnv("PROTECT_AGREED_TERMS_ENABLED", "true");
  const { POST } = await import("@/app/api/v1/verify-agreed-terms/route");
  const res = await POST(
    new NextRequest("http://localhost/api/v1/verify-agreed-terms", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "203.0.113.81" },
      body: JSON.stringify(unsignedEvaluateBody({ deadline: "1", capture: "100" })),
    }),
  );
  assert.equal(res.status, 200);
  const out = (await res.json()) as {
    valid?: boolean;
    reason_code?: string;
    protect_error_code?: string;
  };
  assert.equal(out.valid, false);
  assert.equal(out.protect_error_code, "E_SIGNATURE");
  assert.notEqual(out.protect_error_code, "E_QUOTE_EXPIRED");
  assert.notEqual(out.reason_code, "agreed_terms_expired");
});

test("review mid 1 r_d: unsigned capture above price returns E_SIGNATURE, not a bound code", async () => {
  setEnv("PROTECT_AGREED_TERMS_ENABLED", "true");
  const { POST } = await import("@/app/api/v1/verify-agreed-terms/route");
  const res = await POST(
    new NextRequest("http://localhost/api/v1/verify-agreed-terms", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "203.0.113.82" },
      body: JSON.stringify(
        unsignedEvaluateBody({
          deadline: String(Math.floor(Date.now() / 1000) + 3600),
          capture: "101",
          price: "100",
        }),
      ),
    }),
  );
  assert.equal(res.status, 200);
  const out = (await res.json()) as {
    valid?: boolean;
    reason_code?: string;
    protect_error_code?: string;
  };
  assert.equal(out.valid, false);
  assert.equal(out.protect_error_code, "E_SIGNATURE");
  assert.notEqual(out.reason_code, "agreed_terms_capture_exceeds_price");
});

test("review low 3 r_d: flag-on bridge checks auth before body size", async () => {
  setEnv("PROTECT_AGREED_TERMS_ENABLED", "true");
  setEnv("PROTECT_VET402_API_KEY", BRIDGE_KEY);
  setEnv("PROTECT_BRIDGE_PUBLIC_JWKS", JWKS);
  const { POST } = await import("@/app/api/v1/protect-bridge/agreed-terms-evaluate/route");
  const huge = "9".repeat(70_000);

  const smallNoKey = await POST(
    new NextRequest("http://localhost/api/v1/protect-bridge/agreed-terms-evaluate", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "203.0.113.83" },
      body: "{}",
    }),
  );
  const hugeNoKey = await POST(
    new NextRequest("http://localhost/api/v1/protect-bridge/agreed-terms-evaluate", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "203.0.113.84" },
      body: JSON.stringify({ capture_amount_base: huge }),
    }),
  );
  assert.equal(smallNoKey.status, 401);
  assert.equal(hugeNoKey.status, 401);
  assert.equal(await hugeNoKey.text(), await smallNoKey.text());

  const hugeWithKey = await POST(
    new NextRequest("http://localhost/api/v1/protect-bridge/agreed-terms-evaluate", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${BRIDGE_KEY}`,
        "x-real-ip": "203.0.113.85",
      },
      body: JSON.stringify({ capture_amount_base: huge }),
    }),
  );
  assert.equal(hugeWithKey.status, 413);
  const json = (await hugeWithKey.json()) as { code?: string };
  assert.equal(json.code, "E_PAYLOAD_TOO_LARGE");
});

test("review mid 1 r_d: later verify stages are not called after an earlier stage fails", async () => {
  const { mock } = await import("node:test");
  const verifyMod = await import("@/lib/protect/agreed-terms/verify");
  const stages = verifyMod.agreedTermsVerifyStages;
  const spies = {
    format: mock.method(stages, "checkFormat"),
    signatures: mock.method(stages, "checkDualSignatures"),
    hashChain: mock.method(stages, "checkHashAndChain"),
    deadline: mock.method(stages, "checkDeadline"),
    bounds: mock.method(stages, "checkAmountBounds"),
  };
  try {
    const now = 1_700_000_000;
    const validTerms = await signedTerms(now + 3600);
    const base = {
      capture_amount_base: CAPTURE,
      payment_info_max_amount_base: MAX_AMOUNT,
      payment_info_hash: PAYMENT_HASH,
      chain_id: "8453",
      now_unix: now,
    };

    await verifyAgreedTermsCapture({
      ...base,
      terms: { ...validTerms, type: "agreed_terms.v0" as "agreed_terms.v1" },
    });
    assert.equal(spies.format.mock.callCount(), 1);
    assert.equal(spies.signatures.mock.callCount(), 0);
    assert.equal(spies.hashChain.mock.callCount(), 0);
    assert.equal(spies.deadline.mock.callCount(), 0);
    assert.equal(spies.bounds.mock.callCount(), 0);

    spies.format.mock.resetCalls();
    await verifyAgreedTermsCapture({
      ...base,
      terms: { ...validTerms, buyer_signature: "0x11", seller_signature: "0x22" },
    });
    assert.equal(spies.format.mock.callCount(), 1);
    assert.equal(spies.signatures.mock.callCount(), 1);
    assert.equal(spies.hashChain.mock.callCount(), 0);
    assert.equal(spies.deadline.mock.callCount(), 0);
    assert.equal(spies.bounds.mock.callCount(), 0);

    spies.format.mock.resetCalls();
    spies.signatures.mock.resetCalls();
    await verifyAgreedTermsCapture({
      ...base,
      terms: validTerms,
      payment_info_hash: `0x${"ff".repeat(32)}`,
    });
    assert.equal(spies.format.mock.callCount(), 1);
    assert.equal(spies.signatures.mock.callCount(), 1);
    assert.equal(spies.hashChain.mock.callCount(), 1);
    assert.equal(spies.deadline.mock.callCount(), 0);
    assert.equal(spies.bounds.mock.callCount(), 0);

    spies.format.mock.resetCalls();
    spies.signatures.mock.resetCalls();
    spies.hashChain.mock.resetCalls();
    await verifyAgreedTermsCapture({
      ...base,
      terms: await signedTerms(now - 1),
    });
    assert.equal(spies.format.mock.callCount(), 1);
    assert.equal(spies.signatures.mock.callCount(), 1);
    assert.equal(spies.hashChain.mock.callCount(), 1);
    assert.equal(spies.deadline.mock.callCount(), 1);
    assert.equal(spies.bounds.mock.callCount(), 0);

    spies.format.mock.resetCalls();
    spies.signatures.mock.resetCalls();
    spies.hashChain.mock.resetCalls();
    spies.deadline.mock.resetCalls();
    await verifyAgreedTermsCapture({
      ...base,
      terms: validTerms,
      capture_amount_base: PRICE + 1n,
    });
    assert.equal(spies.format.mock.callCount(), 1);
    assert.equal(spies.signatures.mock.callCount(), 1);
    assert.equal(spies.hashChain.mock.callCount(), 1);
    assert.equal(spies.deadline.mock.callCount(), 1);
    assert.equal(spies.bounds.mock.callCount(), 1);
  } finally {
    spies.format.mock.restore();
    spies.signatures.mock.restore();
    spies.hashChain.mock.restore();
    spies.deadline.mock.restore();
    spies.bounds.mock.restore();
  }
});
