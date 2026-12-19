// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-agreed-terms-openapi.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { privateKeyToAccount } from "viem/accounts";
import {
  AGREED_TERMS_EIP712_TYPES,
  agreedTermsTypedDataDomain,
  type AgreedTermsEip712Message,
} from "@/lib/protect/agreed-terms/eip712";
import { resetProtectBridgeJwksCacheForTests } from "@/lib/protect/bridge-ready";

const { load: yamlLoad } = createRequire(import.meta.url)("js-yaml") as {
  load: (s: string) => unknown;
};

type JsonSchema = Record<string, unknown>;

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
const PAYMENT_HASH = `0x${"11".repeat(32)}`;
const PRICE = 900_000n;
const MAX_AMOUNT = 1_000_000n;
const CAPTURE = 850_000n;
const BRIDGE_KEY = "bridge-test-key";
const JWKS = JSON.stringify({
  keys: [{ kty: "OKP", crv: "Ed25519", x: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", kid: "t" }],
});

function loadOpenApi(): JsonSchema {
  return yamlLoad(readFileSync(join(process.cwd(), "docs/openapi.yaml"), "utf8")) as JsonSchema;
}

function resolveRef(schema: JsonSchema, root: JsonSchema): JsonSchema {
  const ref = schema.$ref;
  if (typeof ref !== "string") return schema;
  const parts = ref.replace(/^#\//, "").split("/");
  let cur: unknown = root;
  for (const part of parts) {
    assert.ok(cur && typeof cur === "object", `openapi $ref ${ref} is missing`);
    cur = (cur as Record<string, unknown>)[part];
  }
  assert.ok(cur && typeof cur === "object", `openapi $ref ${ref} is missing`);
  return resolveRef(cur as JsonSchema, root);
}

function typeMatches(instance: unknown, type: unknown): boolean {
  if (Array.isArray(type)) return type.some((t) => typeMatches(instance, t));
  if (type === "null") return instance === null;
  if (type === "boolean") return typeof instance === "boolean";
  if (type === "string") return typeof instance === "string";
  if (type === "object") return typeof instance === "object" && instance !== null && !Array.isArray(instance);
  if (type === "integer") return typeof instance === "number" && Number.isInteger(instance);
  if (type === "number") return typeof instance === "number";
  return true;
}

function validateAgainstOpenApi(instance: unknown, schema: JsonSchema, root: JsonSchema, path = "$"): string[] {
  const resolved = resolveRef(schema, root);
  const errors: string[] = [];
  if (Array.isArray(resolved.allOf)) {
    for (const sub of resolved.allOf) {
      errors.push(...validateAgainstOpenApi(instance, sub as JsonSchema, root, path));
    }
  }
  if (resolved.const !== undefined && instance !== resolved.const) {
    errors.push(`${path} const`);
  }
  if (Array.isArray(resolved.enum) && !resolved.enum.includes(instance as never)) {
    errors.push(`${path} enum`);
  }
  if (resolved.type !== undefined && !typeMatches(instance, resolved.type)) {
    errors.push(`${path} type`);
    return errors;
  }
  if (typeof resolved.pattern === "string" && typeof instance === "string") {
    if (!new RegExp(resolved.pattern).test(instance)) errors.push(`${path} pattern`);
  }
  const objectLike =
    resolved.type === "object" ||
    resolved.properties !== undefined ||
    resolved.required !== undefined ||
    resolved.additionalProperties === false;
  if (objectLike) {
    if (typeof instance !== "object" || instance === null || Array.isArray(instance)) {
      errors.push(`${path} not object`);
      return errors;
    }
    const obj = instance as Record<string, unknown>;
    for (const key of (resolved.required as string[] | undefined) ?? []) {
      if (!(key in obj)) errors.push(`${path} missing ${key}`);
    }
    const properties = (resolved.properties as Record<string, JsonSchema> | undefined) ?? {};
    if (resolved.additionalProperties === false) {
      for (const key of Object.keys(obj)) {
        if (!(key in properties)) errors.push(`${path} extra ${key}`);
      }
    }
    for (const [key, sub] of Object.entries(properties)) {
      if (key in obj) errors.push(...validateAgainstOpenApi(obj[key], sub, root, `${path}.${key}`));
    }
  }
  return errors;
}

function evaluateResponseSchema(root: JsonSchema): JsonSchema {
  const paths = root.paths as Record<string, { post?: { responses?: Record<string, { content?: { "application/json"?: { schema?: JsonSchema } } }> } }>;
  const schema =
    paths["/api/v1/protect-bridge/agreed-terms-evaluate"]?.post?.responses?.["200"]?.content?.["application/json"]
      ?.schema;
  assert.ok(schema, "openapi 200 schema for agreed-terms-evaluate");
  return schema;
}

async function signedBody(capture: bigint = CAPTURE) {
  const message: AgreedTermsEip712Message = {
    paymentInfoHash: PAYMENT_HASH as `0x${string}`,
    price: PRICE,
    declarationHash: `0x${"22".repeat(32)}`,
    deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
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
    capture_amount_base: capture.toString(),
    payment_info_max_amount_base: MAX_AMOUNT.toString(),
    payment_info_hash: PAYMENT_HASH,
    chain_id: "8453",
  };
}

async function evaluate(body: unknown) {
  setEnv("PROTECT_AGREED_TERMS_ENABLED", "true");
  setEnv("PROTECT_VET402_API_KEY", BRIDGE_KEY);
  setEnv("PROTECT_BRIDGE_PUBLIC_JWKS", JWKS);
  const { POST } = await import("@/app/api/v1/protect-bridge/agreed-terms-evaluate/route");
  return POST(
    new NextRequest("http://localhost/api/v1/protect-bridge/agreed-terms-evaluate", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${BRIDGE_KEY}`,
        "x-real-ip": "203.0.113.70",
      },
      body: JSON.stringify(body),
    }),
  );
}

test("review mid 2: openapi 200 schema accepts a successful agreed-terms-evaluate body", async () => {
  const res = await evaluate(await signedBody());
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal((json as { valid?: boolean }).valid, true);
  const root = loadOpenApi();
  const errors = validateAgainstOpenApi(json, evaluateResponseSchema(root), root);
  assert.deepEqual(errors, []);
});

test("review mid 2: openapi 200 schema accepts a failed agreed-terms-evaluate body", async () => {
  const res = await evaluate(await signedBody(PRICE + 1n));
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal((json as { valid?: boolean }).valid, false);
  const root = loadOpenApi();
  const errors = validateAgainstOpenApi(json, evaluateResponseSchema(root), root);
  assert.deepEqual(errors, []);
});

function verifyRequestSchema(root: JsonSchema): JsonSchema {
  const components = root.components as { schemas?: Record<string, JsonSchema> };
  const schema = components.schemas?.VerifyAgreedTermsRequest;
  assert.ok(schema, "openapi VerifyAgreedTermsRequest");
  return schema;
}

test("review low 2 r_d: OpenAPI request required fields match runtime optional hash and chain", () => {
  const root = loadOpenApi();
  const schema = resolveRef(verifyRequestSchema(root), root);
  const required = (schema.required as string[] | undefined) ?? [];
  assert.equal(required.includes("agreed_terms"), true);
  assert.equal(required.includes("capture_amount_base"), true);
  assert.equal(required.includes("payment_info_max_amount_base"), true);
  assert.equal(required.includes("payment_info_hash"), false);
  assert.equal(required.includes("chain_id"), false);
});

test("review low 2 r_d: omitting payment_info_hash is 200 valid false and matches openapi", async () => {
  const body = await signedBody();
  const { payment_info_hash: _omit, ...withoutHash } = body;
  const requestErrors = validateAgainstOpenApi(withoutHash, verifyRequestSchema(loadOpenApi()), loadOpenApi());
  assert.deepEqual(requestErrors, []);
  const res = await evaluate(withoutHash);
  assert.equal(res.status, 200);
  const json = (await res.json()) as { valid?: boolean; reason_code?: string };
  assert.equal(json.valid, false);
  assert.equal(json.reason_code, "agreed_terms_malformed");
  const root = loadOpenApi();
  const errors = validateAgainstOpenApi(json, evaluateResponseSchema(root), root);
  assert.deepEqual(errors, []);
});

test("review low 2 r_d: omitting chain_id is 200 valid false and matches openapi", async () => {
  const body = await signedBody();
  const { chain_id: _omit, ...withoutChain } = body;
  const requestErrors = validateAgainstOpenApi(withoutChain, verifyRequestSchema(loadOpenApi()), loadOpenApi());
  assert.deepEqual(requestErrors, []);
  const res = await evaluate(withoutChain);
  assert.equal(res.status, 200);
  const json = (await res.json()) as { valid?: boolean; reason_code?: string };
  assert.equal(json.valid, false);
  assert.equal(json.reason_code, "agreed_terms_malformed");
  const root = loadOpenApi();
  const errors = validateAgainstOpenApi(json, evaluateResponseSchema(root), root);
  assert.deepEqual(errors, []);
});
