import { test } from "node:test";
import assert from "node:assert/strict";
import { buildBucketAggregate } from "@/lib/price-reference/aggregate";
import { ledgerUnitsToEur6, ledgerUnitsToUsd6 } from "@/lib/price-reference/ledger-usd";

test("ledgerUnitsToUsd6 converts Base USDC 6-decimal units", () => {
  const usdc = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
  assert.equal(ledgerUnitsToUsd6("1000000", "eip155:8453", usdc), "1.000000");
  assert.equal(ledgerUnitsToUsd6("1000000", "eip155:8453", "usdc"), "1.000000");
});

test("ledgerUnitsToUsd6 does not treat EURC as USD", () => {
  const eurc = "0x60a3E35Cc4bA33E8699B11cFa08Cb3788595954C";
  assert.equal(ledgerUnitsToUsd6("2500000", "eip155:8453", eurc), null);
  assert.equal(ledgerUnitsToUsd6("500000", "eip155:8453", "eurc"), null);
});

test("ledgerUnitsToEur6 normalizes EURC at six decimals without USD conversion", () => {
  const eurc = "0x60a3E35Cc4bA33E8699B11cFa08Cb3788595954C";
  assert.equal(ledgerUnitsToEur6("2500000", "eip155:8453", eurc), "2.500000");
});

test("ledgerUnitsToUsd6 rejects non-catalog assets that suffix-match usdc", () => {
  assert.equal(ledgerUnitsToUsd6("1000000", "eip155:8453", "fakeusdc"), null);
});

test("EURC ledger rows do not shift USD price bands in bucket aggregate", () => {
  const purchases = [
    {
      endpointId: "usdc",
      status: "settled" as const,
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      amountMicro: 1_000_000n,
      eurcMicro: null,
    },
    {
      endpointId: "eurc",
      status: "settled" as const,
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      amountMicro: null,
      eurcMicro: 99_000_000n,
    },
  ];
  const out = buildBucketAggregate({
    input: { use_bucket: "weather", network: null },
    listings_n: 4,
    distinct_settled_30d: 10,
    distinct_settled_usd_30d: 10,
    purchases,
    protectPass: 0,
    protectFail: 0,
  });
  assert.equal(out.status, "ok");
  assert.equal(out.price_usd!.median, "1.000000");
});

test("the ledger holds 6-decimal units on every chain, so no chain divides them again", () => {
  for (const network of ["eip155:56", "stellar:pubnet", "eip155:8453"]) assert.equal(ledgerUnitsToUsd6("15000", network, "usdc"), "0.015000", network);
});

test("ledgerUnitsToUsd6 returns null for unsupported assets", () => {
  assert.equal(ledgerUnitsToUsd6("1000000", "eip155:8453", "0xdead"), null);
});