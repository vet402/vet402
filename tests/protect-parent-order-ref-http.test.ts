// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-parent-order-ref-http.test.ts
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

test("POST verify returns 403 when PARENT_ORDER_REF_ENABLED is false", async () => {
  setEnv("PARENT_ORDER_REF_ENABLED", "false");
  const { POST } = await import("@/app/api/v1/parent-order-ref/verify/route");
  const { NextRequest } = await import("next/server");
  const req = new NextRequest("http://localhost:3000/api/v1/parent-order-ref/verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  const res = await POST(req);
  assert.equal(res.status, 403);
});

test("POST verify returns 200 when flag on and bind is valid", async () => {
  setEnv("PARENT_ORDER_REF_ENABLED", "true");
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
  const { POST } = await import("@/app/api/v1/parent-order-ref/verify/route");
  const { NextRequest } = await import("next/server");
  const req = new NextRequest("http://localhost:3000/api/v1/parent-order-ref/verify", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": "198.51.100.12" },
    body: JSON.stringify({
      child_payment_info_hash: childHash,
      parent_order_ref: {
        type: "parent_order_ref.v1",
        parent_commitment: parentCommitment,
        subcontract_bind: {
          child_payment_info_hash: childHash,
          parent_commitment: parentCommitment,
          role: "subcontract",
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
    }),
  });
  const res = await POST(req);
  const body = (await res.json()) as { valid: boolean; reason_code: string };
  assert.equal(res.status, 200);
  assert.equal(body.valid, true);
  assert.equal(body.reason_code, "parent_order_ref_valid");
});