// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-parent-order-ref-schema.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";
import { computeParentCommitment } from "@/lib/parent-order-ref/commitment";
import { signSubcontractBind } from "@/lib/parent-order-ref/sign";
import { verifyParentOrderRef } from "@/lib/parent-order-ref/verify";

const saved: Record<string, string | undefined> = {};

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const k of Object.keys(saved)) delete saved[k];
});

function setEnv(key: string, value: string | undefined) {
  if (!(key in saved)) saved[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

type JsonSchema = {
  required?: string[];
  properties?: Record<string, JsonSchema>;
  additionalProperties?: boolean;
  enum?: unknown[];
  const?: unknown;
  pattern?: string;
  type?: string | string[];
  minimum?: number;
  maximum?: number;
  examples?: unknown[];
  format?: string;
};

function loadSchema(name: string): JsonSchema {
  return JSON.parse(readFileSync(join(process.cwd(), "public/schemas", name), "utf8")) as JsonSchema;
}

function schemaError(schema: JsonSchema, value: unknown, path: string): string | null {
  if (schema.const !== undefined && value !== schema.const) return `${path} const`;
  if (schema.enum && !schema.enum.includes(value)) return `${path} enum`;
  const types = schema.type === undefined ? [] : Array.isArray(schema.type) ? schema.type : [schema.type];
  if (types.length > 0) {
    const actual =
      value === null ? "null" : Array.isArray(value) ? "array" : typeof value === "number" && Number.isInteger(value) ? "integer" : typeof value;
    const ok = types.some((t) => t === actual || (t === "number" && typeof value === "number"));
    if (!ok) return `${path} type`;
  }
  if (typeof value === "string" && schema.pattern && !new RegExp(schema.pattern).test(value)) return `${path} pattern`;
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) return `${path} minimum`;
    if (schema.maximum !== undefined && value > schema.maximum) return `${path} maximum`;
  }
  if (schema.type === "object" || schema.properties || schema.required) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return `${path} object`;
    const obj = value as Record<string, unknown>;
    for (const key of schema.required ?? []) {
      if (!(key in obj)) return `${path}.${key} required`;
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(obj)) {
        if (!schema.properties || !(key in schema.properties)) return `${path}.${key} additional`;
      }
    }
    for (const [key, child] of Object.entries(schema.properties ?? {})) {
      if (key in obj) {
        const err = schemaError(child, obj[key], `${path}.${key}`);
        if (err) return err;
      }
    }
  }
  return null;
}

async function postVerify(body: unknown, ip: string) {
  const { POST } = await import("@/app/api/v1/parent-order-ref/verify/route");
  const { NextRequest } = await import("next/server");
  const req = new NextRequest("http://localhost:3000/api/v1/parent-order-ref/verify", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": ip },
    body: JSON.stringify(body),
  });
  const res = await POST(req);
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json };
}

async function signedRef(issuedAt = Math.floor(Date.now() / 1000)) {
  const childHash = ("0x" + "11".repeat(32)) as Hex;
  const parentPayHash = ("0x" + "22".repeat(32)) as Hex;
  const parentChainHash = ("0x" + "33".repeat(32)) as Hex;
  const salt = ("0x" + "44".repeat(32)) as Hex;
  const account = privateKeyToAccount(generatePrivateKey());
  const parentCommitment = computeParentCommitment({
    parentPaymentInfoHash: parentPayHash,
    parentChainHash,
    salt,
  });
  const signature = await signSubcontractBind(account, {
    chainId: 8453,
    childPaymentInfoHash: childHash,
    parentCommitment,
    issuedAt,
  });
  return {
    childHash,
    parentCommitment,
    parentOrderRef: {
      type: "parent_order_ref.v1" as const,
      parent_commitment: parentCommitment,
      subcontract_bind: {
        child_payment_info_hash: childHash,
        parent_commitment: parentCommitment,
        role: "subcontract" as const,
        issued_at: issuedAt,
        signature,
      },
      subcontractor_agent: account.address,
    },
  };
}

test("public parent_order_ref.v1 examples pass the verifier as written", async () => {
  const schema = loadSchema("parent_order_ref.v1.json") as JsonSchema & { examples?: Record<string, unknown>[] };
  assert.ok(Array.isArray(schema.examples) && schema.examples.length > 0, "public schema must publish examples");
  for (const example of schema.examples) {
    assert.equal(schemaError(schema, example, "$"), null);
    const bind = example.subcontract_bind as { child_payment_info_hash: string; issued_at: number };
    const out = await verifyParentOrderRef(
      {
        child_payment_info_hash: bind.child_payment_info_hash,
        parent_order_ref: example,
        chain_id: 8453,
      },
      { ignoreEnabledGate: true, nowUnix: bind.issued_at },
    );
    assert.equal("error" in out, false, JSON.stringify(out));
    if ("error" in out) return;
    assert.equal(out.valid, true, JSON.stringify(out));
    assert.equal(out.reason_code, "parent_order_ref_valid");
  }
});

test("schema-conformant parent_order_ref with type verifies", async () => {
  const signed = await signedRef();
  const out = await verifyParentOrderRef(
    {
      child_payment_info_hash: signed.childHash,
      parent_order_ref: signed.parentOrderRef,
      chain_id: 8453,
    },
    { ignoreEnabledGate: true },
  );
  assert.equal("error" in out, false);
  if ("error" in out) return;
  assert.equal(out.valid, true);
  assert.equal(out.reason_code, "parent_order_ref_valid");
});

test("missing type is 400 and matches the public response schema", async () => {
  setEnv("PARENT_ORDER_REF_ENABLED", "true");
  const signed = await signedRef();
  const { type: _type, ...withoutType } = signed.parentOrderRef;
  const { status, json } = await postVerify(
    {
      child_payment_info_hash: signed.childHash,
      parent_order_ref: withoutType,
      chain_id: 8453,
    },
    "198.51.100.71",
  );
  const responseSchema = loadSchema("verify_parent_order_ref_io.v1.json").properties?.response;
  assert.equal(status, 400);
  assert.equal(json.reason_code, "invalid_parent_order_ref_request");
  assert.ok(responseSchema);
  assert.equal(schemaError(responseSchema, json, "$"), null, JSON.stringify(json));
});

test("unknown parent_order_ref field is 400 and matches the public response schema", async () => {
  setEnv("PARENT_ORDER_REF_ENABLED", "true");
  const signed = await signedRef();
  const { status, json } = await postVerify(
    {
      child_payment_info_hash: signed.childHash,
      parent_order_ref: { ...signed.parentOrderRef, extra_field: true },
      chain_id: 8453,
    },
    "198.51.100.72",
  );
  const responseSchema = loadSchema("verify_parent_order_ref_io.v1.json").properties?.response;
  assert.equal(status, 400);
  assert.equal(json.reason_code, "invalid_parent_order_ref_request");
  assert.ok(responseSchema);
  assert.equal(schemaError(responseSchema, json, "$"), null, JSON.stringify(json));
});

test("empty body 400 matches the public response schema", async () => {
  setEnv("PARENT_ORDER_REF_ENABLED", "true");
  const { status, json } = await postVerify({}, "198.51.100.73");
  const responseSchema = loadSchema("verify_parent_order_ref_io.v1.json").properties?.response;
  assert.equal(status, 400);
  assert.ok(responseSchema);
  assert.equal(schemaError(responseSchema, json, "$"), null, JSON.stringify(json));
  assert.notEqual(json.parent_commitment, "0x" + "00".repeat(32));
});

test("caller cannot loosen the bind age window to 30 days", async () => {
  const now = Math.floor(Date.now() / 1000);
  const signed = await signedRef(now - 20 * 24 * 3600);
  const out = await verifyParentOrderRef(
    {
      child_payment_info_hash: signed.childHash,
      parent_order_ref: signed.parentOrderRef,
      chain_id: 8453,
      max_bind_age_seconds: 2_592_000,
    },
    { ignoreEnabledGate: true },
  );
  if ("error" in out) {
    assert.equal(out.error, "invalid_request");
    return;
  }
  assert.equal(out.valid, false);
  assert.equal(out.reason_code, "subcontract_bind_expired");
});

test("HTTP 30-day bind age is rejected or kept expired", async () => {
  setEnv("PARENT_ORDER_REF_ENABLED", "true");
  const now = Math.floor(Date.now() / 1000);
  const signed = await signedRef(now - 20 * 24 * 3600);
  const { status, json } = await postVerify(
    {
      child_payment_info_hash: signed.childHash,
      parent_order_ref: signed.parentOrderRef,
      chain_id: 8453,
      max_bind_age_seconds: 2_592_000,
    },
    "198.51.100.74",
  );
  if (status === 400) {
    const responseSchema = loadSchema("verify_parent_order_ref_io.v1.json").properties?.response;
    assert.ok(responseSchema);
    assert.equal(schemaError(responseSchema, json, "$"), null, JSON.stringify(json));
    return;
  }
  assert.equal(status, 200);
  assert.equal(json.valid, false);
  assert.equal(json.reason_code, "subcontract_bind_expired");
});

test("public schemas and verifier share one generated definition", async () => {
  const { parentOrderRefV1JsonSchema, verifyParentOrderRefIoJsonSchema } = await import(
    "@/lib/parent-order-ref/schema"
  );
  assert.deepEqual(loadSchema("parent_order_ref.v1.json"), parentOrderRefV1JsonSchema());
  assert.deepEqual(loadSchema("verify_parent_order_ref_io.v1.json"), verifyParentOrderRefIoJsonSchema());
});

test("subcontract_role_invalid is either reachable or absent from the public enum", async () => {
  const io = loadSchema("verify_parent_order_ref_io.v1.json");
  const codes = io.properties?.response?.properties?.reason_code?.enum ?? [];
  if (!codes.includes("subcontract_role_invalid")) return;
  const signed = await signedRef();
  const out = await verifyParentOrderRef(
    {
      child_payment_info_hash: signed.childHash,
      parent_order_ref: {
        ...signed.parentOrderRef,
        subcontract_bind: { ...signed.parentOrderRef.subcontract_bind, role: "payer" },
      },
      chain_id: 8453,
    },
    { ignoreEnabledGate: true },
  );
  assert.equal("error" in out, false);
  if ("error" in out) return;
  assert.equal(out.reason_code, "subcontract_role_invalid");
});
