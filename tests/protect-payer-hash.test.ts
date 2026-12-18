// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-payer-hash.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { payerHashConfigured, payerKeyFromAddress } from "@/lib/protect/payer-hash";

const ADDR = "0xAbCdEf0000000000000000000000000000000001";
const CHAIN = "eip155:8453";
const SECRET_32 = "x".repeat(32);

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

test("without secret payerKeyFromAddress returns null and is not configured", () => {
  setEnv("VET402_PAYER_HASH_SECRET", undefined);
  assert.equal(payerHashConfigured(), false);
  assert.equal(payerKeyFromAddress(CHAIN, ADDR), null);
});

test("secret shorter than 32 bytes is treated as unconfigured", () => {
  setEnv("VET402_PAYER_HASH_SECRET", "short");
  assert.equal(payerHashConfigured(), false);
  assert.equal(payerKeyFromAddress(CHAIN, ADDR), null);
});

test("with 32-byte secret payerKeyFromAddress returns 64-char hex", () => {
  setEnv("VET402_PAYER_HASH_SECRET", SECRET_32);
  assert.equal(payerHashConfigured(), true);
  const key = payerKeyFromAddress(CHAIN, ADDR);
  assert.ok(key);
  assert.match(key!, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(key!, /unconfigured:/);
  assert.doesNotMatch(key!, /0x/);
});