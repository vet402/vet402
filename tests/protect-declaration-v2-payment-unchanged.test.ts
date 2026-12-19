// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-declaration-v2-payment-unchanged.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { safePayPlanOf } from "@/lib/mcp/tools";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";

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

const seller = {
  recommendation: "ALLOW",
  verified_terms: null,
  inputShapeHash: "deadbeef",
  alternatives: [],
  url: "https://api.example.com/v1/item",
  payee: "0x1111111111111111111111111111111111111111",
  suggested_max_usd: "0.010000",
} as unknown as CheckSellerOutput;

test("safe_pay_plan JSON unchanged when PROTECT_DECLARATION_V2_ENABLED toggles", () => {
  const url = "https://api.example.com/v1/item";
  setEnv("PROTECT_DECLARATION_V2_ENABLED", undefined);
  const off = JSON.stringify(safePayPlanOf(url, seller));
  setEnv("PROTECT_DECLARATION_V2_ENABLED", "true");
  const on = JSON.stringify(safePayPlanOf(url, seller));
  assert.equal(on, off);
});