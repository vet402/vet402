import { test } from "node:test";
import assert from "node:assert/strict";
import {
  OWN_CHAIN_LIFETIME_MAX_UNITS,
  OWN_CHAIN_MAX_PRICE_UNITS,
  ownChainGate,
  ownChainLaneEnabled,
  ownChainRemaining,
} from "@/lib/observatory/l1-own-chain";

test("L1_OWN_CHAIN_REBUY=off だけ枠を止める", () => {
  assert.equal(ownChainLaneEnabled({}), true);
  assert.equal(ownChainLaneEnabled({ L1_OWN_CHAIN_REBUY: "off" }), false);
  assert.equal(ownChainLaneEnabled({ L1_OWN_CHAIN_REBUY: "OFF" }), false);
  assert.equal(ownChainLaneEnabled({ L1_OWN_CHAIN_REBUY: "on" }), true);
});

test("通算の残りと 1 件の関門", () => {
  const left = ownChainRemaining({ spentUnits: 5_030_000n });
  assert.equal(left, 10_000n);
  assert.equal(ownChainGate({ remainingLifetimeUnits: left, usedInBatchUnits: 0n, priceUnits: 9_000n, closed: false }), "ok");
  assert.equal(ownChainGate({ remainingLifetimeUnits: left, usedInBatchUnits: 0n, priceUnits: 20_000n, closed: false }), "lifetime_cap");
  assert.equal(ownChainGate({ remainingLifetimeUnits: left, usedInBatchUnits: 0n, priceUnits: OWN_CHAIN_MAX_PRICE_UNITS + 1n, closed: false }), "price_high");
  assert.equal(ownChainGate({ remainingLifetimeUnits: OWN_CHAIN_LIFETIME_MAX_UNITS, usedInBatchUnits: 0n, priceUnits: null, closed: false }), "price_unknown");
  assert.equal(ownChainGate({ remainingLifetimeUnits: left, usedInBatchUnits: 0n, priceUnits: 7_000n, closed: true }), "closed");
});