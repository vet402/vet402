import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("price reference stays disabled unless PRICE_REFERENCE_ENABLED is true", async () => {
  delete process.env.PRICE_REFERENCE_ENABLED;
  const { priceReferenceEnabled } = await import("@/lib/price-reference/config");
  assert.equal(priceReferenceEnabled(), false);
});

test("bulk price reference stays disabled unless PRICE_REFERENCE_BULK_ENABLED is true", async () => {
  delete process.env.PRICE_REFERENCE_ENABLED;
  delete process.env.PRICE_REFERENCE_BULK_ENABLED;
  const { priceReferenceBulkEnabled } = await import("@/lib/price-reference/config");
  assert.equal(priceReferenceBulkEnabled(), false);
});

test("bulk stays disabled when only PRICE_REFERENCE_BULK_ENABLED is true", async () => {
  delete process.env.PRICE_REFERENCE_ENABLED;
  process.env.PRICE_REFERENCE_BULK_ENABLED = "true";
  const { priceReferenceBulkEnabled } = await import("@/lib/price-reference/config");
  assert.equal(priceReferenceBulkEnabled(), false);
  delete process.env.PRICE_REFERENCE_BULK_ENABLED;
});

test("existing payment signing module is unchanged by price reference import graph", () => {
  const payerSrc = readFileSync("src/lib/observatory/x402-payer.ts", "utf8");
  assert.ok(payerSrc.includes("signX402Payment"), "signX402Payment still present");
  const bulkSrc = readFileSync("src/app/api/v1/price-reference/bulk/route.ts", "utf8");
  assert.ok(!bulkSrc.includes("signX402Payment"), "bulk route does not call payment signing");
});