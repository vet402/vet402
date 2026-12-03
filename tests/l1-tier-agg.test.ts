import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TIER_AGG_SELECTION,
  tierAggActive,
  tierAggGate,
  tierAggMaxPriceUnits,
  tierAggMaxUnitsPerDay,
  tierAggRemaining,
} from "@/lib/observatory/l1-tier-agg";

const ENABLED_ENV = {
  L1_AGG_SCHEDULER: "1",
  L1_AGG_DAILY_CAP_USDC: "1",
  L1_AGG_MAX_PRICE_PER_CALL_USDC: "0.05",
  L1_AGG_TARGET_INTERVAL_H: "48",
  AGG_TIER_TOP_N: "25",
};

test("tier_agg is off unless the flag and all four settings are positive", () => {
  assert.equal(tierAggActive({}), null);
  assert.equal(tierAggActive({ ...ENABLED_ENV, L1_AGG_SCHEDULER: "0" }), null);
  assert.equal(tierAggActive({ ...ENABLED_ENV, L1_AGG_DAILY_CAP_USDC: "0" }), null);
  const c = tierAggActive(ENABLED_ENV);
  assert.ok(c);
  assert.equal(c?.dailyCapUsdc, 1);
  assert.equal(TIER_AGG_SELECTION, "tier_agg");
});

test("daily cap and per-call cap in USDC base units", () => {
  const c = tierAggActive(ENABLED_ENV)!;
  assert.equal(tierAggMaxUnitsPerDay(c), 1_000_000n);
  assert.equal(tierAggMaxPriceUnits(c), 50_000n);
});

test("tier_agg gate: price, daily remainder, closed", () => {
  const c = tierAggActive(ENABLED_ENV)!;
  const remaining = tierAggRemaining(c, { paid: 0, spentUnits: 0n });
  const ok = {
    remaining,
    usedInBatch: { paid: 0, spentUnits: 0n },
    priceUnits: 40_000n,
    maxPriceUnits: tierAggMaxPriceUnits(c),
    closed: false,
  };
  assert.equal(tierAggGate(ok), "ok");
  assert.equal(tierAggGate({ ...ok, priceUnits: 60_000n }), "price_unknown");
  assert.equal(tierAggGate({ ...ok, usedInBatch: { paid: 0, spentUnits: 970_000n } }), "usd_cap");
  assert.equal(tierAggGate({ ...ok, closed: true }), "closed");
});