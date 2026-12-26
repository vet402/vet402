// The session total is counted in whole micros. Every cent amount must keep its exact value.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  releaseSessionSpend, resetSessionSpendForTests, sessionSpentMicrosTotal, tryReserveSessionSpend, tryReserveSessionSpendMicros,
} from "../dist/policy-env.js";

test("a payment of exactly the cap fits, and one micro more does not, for every cent up to 100 USD", () => {
  for (let cents = 1; cents <= 10_000; cents += 1) {
    const usd = cents / 100;
    const micros = BigInt(cents) * 10_000n;
    resetSessionSpendForTests();
    assert.equal(tryReserveSessionSpendMicros(micros + 1n, usd), false, `${usd} plus a micro`);
    assert.equal(tryReserveSessionSpendMicros(micros, usd), true, `${usd} by micros`);
    releaseSessionSpend(usd);
    assert.equal(sessionSpentMicrosTotal(), 0n, `${usd} released`);
    assert.equal(tryReserveSessionSpend(usd, usd), true, `${usd} by dollars`);
    assert.equal(sessionSpentMicrosTotal(), micros, `${usd} total`);
  }
  resetSessionSpendForTests();
});
