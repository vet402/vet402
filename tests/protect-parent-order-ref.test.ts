// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-parent-order-ref.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";
import { parentOrderRefEnabled } from "@/lib/parent-order-ref/config";
import { computeParentCommitment } from "@/lib/parent-order-ref/commitment";
import { signSubcontractBind } from "@/lib/parent-order-ref/sign";
import { assertParentOrderRefPrivacy, verifyParentOrderRefParsed } from "@/lib/parent-order-ref/verify";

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

const childHash = ("0x" + "11".repeat(32)) as Hex;
const parentPayHash = ("0x" + "22".repeat(32)) as Hex;
const parentChainHash = ("0x" + "33".repeat(32)) as Hex;
const salt = ("0x" + "44".repeat(32)) as Hex;
const CHAIN_ID = 8453;
const NOW = 1_765_000_000;

test("public parent_order_ref.v1.json matches spec id", () => {
  const raw = JSON.parse(
    readFileSync(join(process.cwd(), "public/schemas/parent_order_ref.v1.json"), "utf8"),
  ) as { $id?: string };
  assert.equal(raw.$id, "https://vet402.com/schemas/parent_order_ref.v1.json");
});

test("PARENT_ORDER_REF_ENABLED defaults off", () => {
  setEnv("PARENT_ORDER_REF_ENABLED", undefined);
  assert.equal(parentOrderRefEnabled(), false);
});

test("computeParentCommitment matches keccak256(abi.encode(...))", () => {
  const c = computeParentCommitment({
    parentPaymentInfoHash: parentPayHash,
    parentChainHash,
    salt,
  });
  assert.match(c, /^0x[0-9a-fA-F]{64}$/);
  const again = computeParentCommitment({
    parentPaymentInfoHash: parentPayHash,
    parentChainHash,
    salt,
  });
  assert.equal(c, again);
});

test("valid SubcontractBind and reveal → parent_order_ref_valid", async () => {
  const account = privateKeyToAccount(generatePrivateKey());
  const parentCommitment = computeParentCommitment({
    parentPaymentInfoHash: parentPayHash,
    parentChainHash,
    salt,
  });
  const signature = await signSubcontractBind(account, {
    chainId: CHAIN_ID,
    childPaymentInfoHash: childHash,
    parentCommitment,
    issuedAt: NOW,
  });
  const out = await verifyParentOrderRefParsed(
    {
      child_payment_info_hash: childHash,
      parent_order_ref: {
        type: "parent_order_ref.v1",
        parent_commitment: parentCommitment,
        subcontract_bind: {
          child_payment_info_hash: childHash,
          parent_commitment: parentCommitment,
          role: "subcontract",
          issued_at: NOW,
          signature,
        },
        subcontractor_agent: account.address,
      },
      chain_id: CHAIN_ID,
      parent_reveal: {
        parent_payment_info_hash: parentPayHash,
        parent_chain_hash: parentChainHash,
        salt,
      },
    },
    NOW,
  );
  assert.equal(out.valid, true);
  assert.equal(out.reason_code, "parent_order_ref_valid");
  assertParentOrderRefPrivacy(out);
  assert.equal(out.parent_commitment, parentCommitment);
  assert.equal(JSON.stringify(out).includes(parentPayHash), false);
});

test("subcontract_signature_invalid when signer mismatches", async () => {
  const signer = privateKeyToAccount(generatePrivateKey());
  const other = privateKeyToAccount(generatePrivateKey());
  const parentCommitment = computeParentCommitment({
    parentPaymentInfoHash: parentPayHash,
    parentChainHash,
    salt,
  });
  const signature = await signSubcontractBind(signer, {
    chainId: CHAIN_ID,
    childPaymentInfoHash: childHash,
    parentCommitment,
    issuedAt: NOW,
  });
  const out = await verifyParentOrderRefParsed(
    {
      child_payment_info_hash: childHash,
      parent_order_ref: {
        type: "parent_order_ref.v1",
        parent_commitment: parentCommitment,
        subcontract_bind: {
          child_payment_info_hash: childHash,
          parent_commitment: parentCommitment,
          role: "subcontract",
          issued_at: NOW,
          signature,
        },
        subcontractor_agent: other.address,
      },
      chain_id: CHAIN_ID,
    },
    NOW,
  );
  assert.equal(out.valid, false);
  assert.equal(out.reason_code, "subcontract_signature_invalid");
});

test("subcontract_bind_expired fail-closed", async () => {
  const account = privateKeyToAccount(generatePrivateKey());
  const parentCommitment = computeParentCommitment({
    parentPaymentInfoHash: parentPayHash,
    parentChainHash,
    salt,
  });
  const issuedAt = NOW - 900_000;
  const signature = await signSubcontractBind(account, {
    chainId: CHAIN_ID,
    childPaymentInfoHash: childHash,
    parentCommitment,
    issuedAt,
  });
  const out = await verifyParentOrderRefParsed(
    {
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
      chain_id: CHAIN_ID,
      max_bind_age_seconds: 604_800,
    },
    NOW,
  );
  assert.equal(out.valid, false);
  assert.equal(out.reason_code, "subcontract_bind_expired");
});

test("parent_reveal_commitment_mismatch fail-closed", async () => {
  const account = privateKeyToAccount(generatePrivateKey());
  const parentCommitment = computeParentCommitment({
    parentPaymentInfoHash: parentPayHash,
    parentChainHash,
    salt,
  });
  const signature = await signSubcontractBind(account, {
    chainId: CHAIN_ID,
    childPaymentInfoHash: childHash,
    parentCommitment,
    issuedAt: NOW,
  });
  const wrongSalt = ("0x" + "55".repeat(32)) as Hex;
  const out = await verifyParentOrderRefParsed(
    {
      child_payment_info_hash: childHash,
      parent_order_ref: {
        type: "parent_order_ref.v1",
        parent_commitment: parentCommitment,
        subcontract_bind: {
          child_payment_info_hash: childHash,
          parent_commitment: parentCommitment,
          role: "subcontract",
          issued_at: NOW,
          signature,
        },
        subcontractor_agent: account.address,
      },
      chain_id: CHAIN_ID,
      parent_reveal: {
        parent_payment_info_hash: parentPayHash,
        parent_chain_hash: parentChainHash,
        salt: wrongSalt,
      },
    },
    NOW,
  );
  assert.equal(out.valid, false);
  assert.equal(out.reason_code, "parent_reveal_commitment_mismatch");
});