// Public seller-plan charged meaning: whether this call took a payment.
// Run: env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/seller-plan-charged-docs.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

function sellerPlanSlice(file: string, text: string): string {
  if (file.endsWith("api-endpoints-data.tsx")) {
    const start = text.indexOf('path: "/api/v1/billing/seller-plan"');
    assert.ok(start >= 0, `${file}: seller-plan card`);
    const end = text.indexOf('path: "/api/v1/billing/seller-plan/proof"', start);
    assert.ok(end > start, `${file}: seller-plan card end`);
    return text.slice(start, end);
  }
  const startKey = file.endsWith(".json") ? '"/api/v1/billing/seller-plan"' : "\n  /api/v1/billing/seller-plan:";
  const endKey = file.endsWith(".json") ? '"/api/v1/billing/seller-plan/proof"' : "\n  /api/v1/billing/seller-plan/proof:";
  const start = text.indexOf(startKey);
  assert.ok(start >= 0, `${file}: seller-plan path`);
  const proof = text.indexOf(endKey, start + startKey.length);
  assert.ok(proof > start, `${file}: seller-plan path end`);
  return text.slice(start, proof);
}

const SURFACES = [
  "docs/openapi.yaml",
  "data/listings/openapi.json",
  "src/lib/docs/api-endpoints-data.tsx",
] as const;

test("pp10 medium: public seller-plan docs say charged means this call took a payment", () => {
  for (const file of SURFACES) {
    const slice = sellerPlanSlice(file, readFileSync(file, "utf8"));
    assert.match(slice.replace(/\s+/g, " "), /charged.{0,80}this call took a payment/i, file);
    assert.match(slice, /already_settled/, file);
    assert.match(slice, /charged.{0,40}false/, file);
    assert.doesNotMatch(slice, /[—–]/, file);
    assert.doesNotMatch(slice, /\b(we|our|us)\b/i, file);
  }
});
