// 2026-11-30 (TEN_OUT_OF_TEN A-L2): aggregator tier settings and the commitment page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  aggTierConfig,
  aggTierPurchasingOff,
  estimateAggDailySpendUsdc,
} from "@/lib/observatory/agg-tier-config";
import { DAILY_BUDGET_USD } from "@/lib/observatory/budget";

test("defaults are 0: the tier adds no purchase and no spend until the owner sets an amount", () => {
  const c = aggTierConfig({});
  assert.deepEqual(c, { dailyCapUsdc: 0, maxPricePerCallUsdc: 0, targetIntervalH: 0, topN: 0 });
  assert.equal(aggTierPurchasingOff(c), true);
});

test("broken and negative values fall back to 0", () => {
  const c = aggTierConfig({
    L1_AGG_DAILY_CAP_USDC: "abc",
    L1_AGG_MAX_PRICE_PER_CALL_USDC: "-1",
    L1_AGG_TARGET_INTERVAL_H: "NaN",
    AGG_TIER_TOP_N: " ",
  });
  assert.deepEqual(c, { dailyCapUsdc: 0, maxPricePerCallUsdc: 0, targetIntervalH: 0, topN: 0 });
});

test("the daily cap stays inside the shared daily budget, the per-call cap inside the daily cap", () => {
  const c = aggTierConfig({
    L1_AGG_DAILY_CAP_USDC: "1000",
    L1_AGG_MAX_PRICE_PER_CALL_USDC: "5000",
    L1_AGG_TARGET_INTERVAL_H: "6",
    AGG_TIER_TOP_N: "50.7",
  });
  assert.equal(c.dailyCapUsdc, DAILY_BUDGET_USD);
  assert.equal(c.maxPricePerCallUsdc, DAILY_BUDGET_USD);
  assert.equal(c.targetIntervalH, 6);
  assert.equal(c.topN, 50);
  assert.equal(aggTierPurchasingOff(c), false);
});

test("estimate: price x (24 / interval), sellers above the per-call cap not counted", () => {
  const c = { dailyCapUsdc: 5, maxPricePerCallUsdc: 0.05, targetIntervalH: 12, topN: 3 };
  assert.equal(estimateAggDailySpendUsdc([0.01, 0.05, 0.2], c), 0.12);
  assert.equal(estimateAggDailySpendUsdc([0.01], { ...c, targetIntervalH: 0 }), 0);
});

test("the commitment page reads the settings, states targets are not guarantees, and is in the sitemap", () => {
  const page = readFileSync("src/app/commitments/aggregator-tier/page.tsx", "utf8");
  assert.match(page, /aggTierConfig\(\)/);
  for (const name of ["AGG_TIER_TOP_N", "L1_AGG_TARGET_INTERVAL_H", "L1_AGG_DAILY_CAP_USDC", "L1_AGG_MAX_PRICE_PER_CALL_USDC"]) {
    assert.ok(page.includes(name), name);
  }
  assert.match(page, /Targets, not guarantees/);
  assert.ok(!/\$\d/.test(page), "the page writes no dollar amount");
  const sitemap = readFileSync("src/app/sitemap.ts", "utf8");
  assert.ok(sitemap.includes("/commitments/aggregator-tier"));
});
