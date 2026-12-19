import { test } from "node:test";
import assert from "node:assert/strict";
import { ledgerUnitsToUsd6 } from "@/lib/price-reference/ledger-usd";

test("ledgerUnitsToUsd6 converts Base USDC 6-decimal units", () => {
  const usdc = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
  assert.equal(ledgerUnitsToUsd6("1000000", "eip155:8453", usdc), "1.000000");
  assert.equal(ledgerUnitsToUsd6("1000000", "eip155:8453", "usdc"), "1.000000");
});

test("ledgerUnitsToUsd6 converts Base EURC with the same 6-decimal scale", () => {
  const eurc = "0x60a3E35Cc4bA33E8699B11cFa08Cb3788595954C";
  assert.equal(ledgerUnitsToUsd6("2500000", "eip155:8453", eurc), "2.500000");
  assert.equal(ledgerUnitsToUsd6("500000", "eip155:8453", "eurc"), "0.500000");
});

test("ledgerUnitsToUsd6 returns null for unsupported assets", () => {
  assert.equal(ledgerUnitsToUsd6("1000000", "eip155:8453", "0xdead"), null);
});