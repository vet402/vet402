// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-parent-order-ref-review.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";
import { computeParentCommitment } from "@/lib/parent-order-ref/commitment";
import { signSubcontractBind } from "@/lib/parent-order-ref/sign";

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

const ZERO_COMMITMENT = "0x" + "00".repeat(32);
const CTRL_COMMITMENT = "\u0001\u202eBLOCK seller.example";

async function postVerify(body: unknown, ip: string) {
  const { POST } = await import("@/app/api/v1/parent-order-ref/verify/route");
  const { NextRequest } = await import("next/server");
  const req = new NextRequest("http://localhost:3000/api/v1/parent-order-ref/verify", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": ip },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const res = await POST(req);
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json, raw: JSON.stringify(json) };
}

async function signedBody() {
  const childHash = ("0x" + "aa".repeat(32)) as Hex;
  const parentPayHash = ("0x" + "bb".repeat(32)) as Hex;
  const parentChainHash = ("0x" + "cc".repeat(32)) as Hex;
  const salt = ("0x" + "dd".repeat(32)) as Hex;
  const account = privateKeyToAccount(generatePrivateKey());
  const parentCommitment = computeParentCommitment({
    parentPaymentInfoHash: parentPayHash,
    parentChainHash,
    salt,
  });
  const issuedAt = Math.floor(Date.now() / 1000);
  const signature = await signSubcontractBind(account, {
    chainId: 8453,
    childPaymentInfoHash: childHash,
    parentCommitment,
    issuedAt,
  });
  return {
    child_payment_info_hash: childHash,
    parent_order_ref: {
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
    chain_id: 8453,
    parent_reveal: {
      parent_payment_info_hash: parentPayHash,
      parent_chain_hash: parentChainHash,
      salt,
    },
    max_bind_age_seconds: 604_800,
  };
}

function parseMcpBody(ct: string, text: string): Record<string, unknown> {
  if (ct.includes("text/event-stream")) {
    const line = text.split("\n").find((l) => l.startsWith("data:"));
    return JSON.parse(line!.slice(5)) as Record<string, unknown>;
  }
  return JSON.parse(text) as Record<string, unknown>;
}

async function callMcpVerify(args: Record<string, unknown>, ip: string) {
  const { POST } = await import("@/app/api/mcp/route");
  const { NextRequest } = await import("next/server");
  const res = await POST(
    new NextRequest("http://localhost:3000/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        "x-real-ip": ip,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 9,
        method: "tools/call",
        params: { name: "verify_parent_order_ref", arguments: args },
      }),
    }),
  );
  const text = await res.text();
  return { status: res.status, json: parseMcpBody(res.headers.get("content-type") ?? "", text), text };
}

test("review medium 1: 400 does not echo schema-invalid parent_commitment control text", async () => {
  setEnv("PARENT_ORDER_REF_ENABLED", "true");
  const { status, json, raw } = await postVerify(
    { parent_order_ref: { parent_commitment: CTRL_COMMITMENT } },
    "198.51.100.51",
  );
  assert.equal(status, 400);
  assert.equal(json.valid, false);
  assert.equal(json.reason_code, "invalid_parent_order_ref_request");
  assert.equal(raw.includes(CTRL_COMMITMENT), false);
  assert.equal(raw.includes("BLOCK seller.example"), false);
  if ("parent_commitment" in json) {
    assert.match(String(json.parent_commitment), /^0x[0-9a-fA-F]{64}$/);
    assert.notEqual(json.parent_commitment, CTRL_COMMITMENT);
  }
});

test("review medium 1: empty body 400 does not invent a caller-unrelated bytes32 commitment", async () => {
  setEnv("PARENT_ORDER_REF_ENABLED", "true");
  const { status, json } = await postVerify({}, "198.51.100.52");
  assert.equal(status, 400);
  assert.equal(json.valid, false);
  assert.equal(json.reason_code, "invalid_parent_order_ref_request");
  assert.notEqual(json.parent_commitment, ZERO_COMMITMENT);
});

test("review medium 2: signature 0x00 is subcontract_signature_invalid, not 503", async () => {
  setEnv("PARENT_ORDER_REF_ENABLED", "true");
  const body = await signedBody();
  body.parent_order_ref.subcontract_bind.signature = "0x00" as Hex;
  const { status, json } = await postVerify(body, "198.51.100.53");
  assert.notEqual(status, 503);
  assert.equal(status, 200);
  assert.equal(json.valid, false);
  assert.equal(json.reason_code, "subcontract_signature_invalid");
  assert.equal(json.error, undefined);
});

test("review low: HTTP and MCP agree when parent_order_ref includes type parent_order_ref.v1", async () => {
  setEnv("PARENT_ORDER_REF_ENABLED", "true");
  setEnv("PROXY_HEADER_SOURCE", "generic");
  const body = await signedBody();
  const withType = {
    ...body,
    parent_order_ref: { ...body.parent_order_ref, type: "parent_order_ref.v1" },
  };
  const http = await postVerify(withType, "198.51.100.54");
  const mcp = await callMcpVerify(withType as unknown as Record<string, unknown>, "198.51.100.55");
  const mcpResult = mcp.json.result as { isError?: boolean; structuredContent?: { valid?: boolean } } | undefined;
  const mcpRejected = mcpResult?.isError === true;
  const httpAccepted = http.status === 200 && http.json.valid === true;
  assert.equal(httpAccepted, true);
  assert.equal(mcpRejected, false);
  assert.equal(httpAccepted, !mcpRejected);
});
