// L1 の買い直しの枠（src/lib/observatory/l1-refresh.ts・2026-11-29）の純関数。DB は tests/l1-refresh-lane.pg.test.ts。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  REFRESH_MAX_PER_DAY_CEILING,
  REFRESH_MIN_AGE_DAYS,
  refreshGate,
  refreshLaneLimits,
  refreshRemaining,
} from "@/lib/observatory/l1-refresh";
import { DAILY_BUDGET_USD } from "@/lib/observatory/budget";
import { SELLER_INDEX_DELIVERY_WINDOW_DAYS } from "@/lib/sellers/seller-index";

test("既定は無効: 未設定・0・片方だけ・空・壊れた値・負の値は null", () => {
  const cases: Record<string, string | undefined>[] = [
    {},
    { L1_REFRESH_MAX_PER_DAY: "0", L1_REFRESH_MAX_USD_PER_DAY: "0" },
    { L1_REFRESH_MAX_PER_DAY: "10" },
    { L1_REFRESH_MAX_USD_PER_DAY: "1" },
    { L1_REFRESH_MAX_PER_DAY: "10", L1_REFRESH_MAX_USD_PER_DAY: "0" },
    { L1_REFRESH_MAX_PER_DAY: "0", L1_REFRESH_MAX_USD_PER_DAY: "1" },
    { L1_REFRESH_MAX_PER_DAY: "", L1_REFRESH_MAX_USD_PER_DAY: "" },
    { L1_REFRESH_MAX_PER_DAY: "abc", L1_REFRESH_MAX_USD_PER_DAY: "1" },
    { L1_REFRESH_MAX_PER_DAY: "-5", L1_REFRESH_MAX_USD_PER_DAY: "1" },
    { L1_REFRESH_MAX_PER_DAY: "5.5", L1_REFRESH_MAX_USD_PER_DAY: "1" },
    { L1_REFRESH_MAX_PER_DAY: "10", L1_REFRESH_MAX_USD_PER_DAY: "-1" },
    { L1_REFRESH_MAX_PER_DAY: "10", L1_REFRESH_MAX_USD_PER_DAY: "1e3" },
    { L1_REFRESH_MAX_PER_DAY: "10", L1_REFRESH_MAX_USD_PER_DAY: "NaN" },
    { L1_REFRESH_MAX_PER_DAY: "10", L1_REFRESH_MAX_USD_PER_DAY: "0.0000001" },
  ];
  for (const env of cases) assert.equal(refreshLaneLimits(env), null, JSON.stringify(env));
});

test("両方が正なら有効。額は共有の日次上限で、件数は天井で頭打ち（既存の上限を上げない）", () => {
  assert.deepEqual(refreshLaneLimits({ L1_REFRESH_MAX_PER_DAY: "55", L1_REFRESH_MAX_USD_PER_DAY: "0.40" }), {
    maxPerDay: 55,
    maxUnitsPerDay: 400_000n,
  });
  assert.deepEqual(refreshLaneLimits({ L1_REFRESH_MAX_PER_DAY: " 3 ", L1_REFRESH_MAX_USD_PER_DAY: " 0.5 " }), {
    maxPerDay: 3,
    maxUnitsPerDay: 500_000n,
  });
  const big = refreshLaneLimits({ L1_REFRESH_MAX_PER_DAY: "999999", L1_REFRESH_MAX_USD_PER_DAY: "999999" });
  assert.equal(big?.maxPerDay, REFRESH_MAX_PER_DAY_CEILING);
  assert.equal(big?.maxUnitsPerDay, BigInt(DAILY_BUDGET_USD) * 1_000_000n);
});

test("その日にもう使った分を引く。使い切ったら 0（負にしない）", () => {
  const limits = { maxPerDay: 5, maxUnitsPerDay: 40_000n };
  assert.deepEqual(refreshRemaining(limits, { paid: 0, spentUnits: 0n }), { count: 5, units: 40_000n });
  assert.deepEqual(refreshRemaining(limits, { paid: 2, spentUnits: 14_000n }), { count: 3, units: 26_000n });
  assert.deepEqual(refreshRemaining(limits, { paid: 9, spentUnits: 90_000n }), { count: 0, units: 0n });
});

test("候補 1 件の関門: 件数・額・読めない額・閉じた枠", () => {
  const remaining = { count: 2, units: 15_000n };
  const ok = { remaining, usedInBatch: { paid: 0, spentUnits: 0n }, priceUnits: 7_000n, closed: false };
  assert.equal(refreshGate(ok), "ok");
  assert.equal(refreshGate({ ...ok, usedInBatch: { paid: 1, spentUnits: 7_000n } }), "ok");
  assert.equal(refreshGate({ ...ok, usedInBatch: { paid: 2, spentUnits: 14_000n } }), "count_cap");
  assert.equal(refreshGate({ ...ok, usedInBatch: { paid: 1, spentUnits: 9_000n } }), "usd_cap");
  assert.equal(refreshGate({ ...ok, priceUnits: 15_001n }), "usd_cap");
  assert.equal(refreshGate({ ...ok, priceUnits: 15_000n }), "ok");
  assert.equal(refreshGate({ ...ok, priceUnits: null }), "price_unknown");
  assert.equal(refreshGate({ ...ok, priceUnits: 0n }), "price_unknown");
  assert.equal(refreshGate({ ...ok, closed: true }), "closed");
  assert.equal(refreshGate({ ...ok, remaining: { count: 0, units: 15_000n } }), "count_cap");
});

test("買い直しは索引の窓が切れる前に始まる", () => {
  assert.ok(REFRESH_MIN_AGE_DAYS < SELLER_INDEX_DELIVERY_WINDOW_DAYS);
  assert.ok(REFRESH_MIN_AGE_DAYS > 6, "longer than the ordinary 6-day sweep window");
});
