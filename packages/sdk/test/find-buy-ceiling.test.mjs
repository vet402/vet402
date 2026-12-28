import test from "node:test";
import assert from "node:assert/strict";
import { usdToMicrosFloor } from "../dist/find-buy-ceiling.js";

test("usdToMicrosFloor: 2.01 USD is 2010000 micros (float edge)", () => {
  assert.equal(usdToMicrosFloor(2.01), 2_010_000n);
});

test("usdToMicrosFloor: unusable amounts return null", () => {
  assert.equal(usdToMicrosFloor(1e20), null);
  assert.equal(usdToMicrosFloor(1e-9), null);
  assert.equal(usdToMicrosFloor(0), null);
  assert.equal(usdToMicrosFloor(Number.NaN), null);
});

test("session spend reserve does not reserve under an unusable USD cap", async () => {
  const { createSessionSpendReserve } = await import("../dist/session-spend-reserve.js");
  assert.equal(createSessionSpendReserve(1e20).tryReserve(1n), false);
});