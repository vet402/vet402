import { test } from "node:test";
import assert from "node:assert/strict";

import { MAX_PER_PURCHASE_UNITS } from "@/lib/observatory/max-purchase-units";
import {
  sellerPlanWeeklyBuyDue,
  sellerPlanWeeklyDayOffsetInWeek,
  sellerPlanWeeklyL1RunSlotIndex,
  sellerPlanWeeklyRetestCapUnits,
  sellerPlanWeeklyRetestRequests,
  sellerPlanWeeklyRunSlotOnDueDay,
  sellerPlanWeeklyWeekIndex,
  sellerPlanWeeklyWeekStartMs,
  SELLER_PLAN_WEEKLY_MAX_UNITS,
} from "@/lib/observatory/seller-plan-weekly-retest";

const TEST_SCHEDULING_PEPPER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const HOST = "paid-external.example";
const PERIOD_START_MS = Date.parse("2026-01-01T00:00:00.000Z");
const PERIOD_KEY = String(PERIOD_START_MS + 30 * 24 * 60 * 60 * 1000);

function externalPaidClass() {
  return { host: HOST, own: false, has_seller_plan_ledger: true };
}
function ownClass() {
  return { host: HOST, own: true, has_seller_plan_ledger: true };
}
function missingLedgerClass() {
  return { host: HOST, own: false, has_seller_plan_ledger: false };
}

function weeklyDueNow(host: string, periodKey: string, weekIndex: number): { nowMs: number; todayUtc: string } {
  const dayOffset = sellerPlanWeeklyDayOffsetInWeek(host, periodKey, weekIndex, TEST_SCHEDULING_PEPPER);
  const runSlot = sellerPlanWeeklyRunSlotOnDueDay(host, periodKey, weekIndex, TEST_SCHEDULING_PEPPER);
  assert.ok(dayOffset !== null && runSlot !== null);
  const weekStart = sellerPlanWeeklyWeekStartMs(PERIOD_START_MS, weekIndex);
  const base = {
    host,
    periodKey,
    weekIndex,
    periodStartMs: PERIOD_START_MS,
    schedulingPepper: TEST_SCHEDULING_PEPPER,
  };
  for (let d = dayOffset; d < 7; d++) {
    const dayStartMs = weekStart + d * 24 * 60 * 60 * 1000;
    const todayUtc = new Date(dayStartMs).toISOString().slice(0, 10);
    for (let minute = 0; minute < 24 * 60; minute++) {
      const nowMs = dayStartMs + minute * 60 * 1000;
      if (d === dayOffset && sellerPlanWeeklyL1RunSlotIndex(nowMs) !== runSlot) continue;
      if (sellerPlanWeeklyBuyDue({ ...base, todayUtc, nowMs })) return { nowMs, todayUtc };
    }
  }
  assert.fail("test helper must land on a due run");
}

async function runWeeklyRetest(input: {
  price: string;
  grantClass: { own: boolean; has_seller_plan_ledger: boolean };
  maxUnits?: bigint;
}) {
  const maxUnits = input.maxUnits ?? MAX_PER_PURCHASE_UNITS;
  const weekIndex = sellerPlanWeeklyWeekIndex(PERIOD_START_MS, Date.parse("2026-06-15T12:00:00.000Z"));
  const { nowMs, todayUtc } = weeklyDueNow(HOST, PERIOD_KEY, weekIndex);
  let n = 0;
  const db = {
    async execute() {
      n++;
      if (n === 1) return [];
      if (n === 2) {
        return [
          {
            host: HOST,
            period_key: PERIOD_KEY,
            period_start_ms: String(PERIOD_START_MS),
            ends_on: "2027-01-01",
          },
        ];
      }
      if (n === 3) {
        return [{ host: HOST, own: input.grantClass.own, has_seller_plan_ledger: input.grantClass.has_seller_plan_ledger }];
      }
      return [
        {
          resource_url: `https://${HOST}/listing`,
          pay_to: "0x2222222222222222222222222222222222222222",
          price_amount: input.price,
        },
      ];
    },
  };
  const rows = await sellerPlanWeeklyRetestRequests(db, new Set([HOST]), [], maxUnits, new Set(), {
    nowMs,
    todayUtc,
    schedulingPepper: TEST_SCHEDULING_PEPPER,
  });
  return rows;
}

test("sellerPlanWeeklyRetestCapUnits: external ledger pays up to MAX_PER_PURCHASE_UNITS", () => {
  assert.equal(
    sellerPlanWeeklyRetestCapUnits(MAX_PER_PURCHASE_UNITS, { own: false, hasSellerPlanLedger: true }),
    MAX_PER_PURCHASE_UNITS,
  );
  assert.equal(SELLER_PLAN_WEEKLY_MAX_UNITS, 250_000n);
});

test("#1 external paid host, cheapest listing $0.20 → one request at $0.20", async () => {
  const rows = await runWeeklyRetest({ price: "200000", grantClass: externalPaidClass() });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.amountUnits, "200000");
});

test("#2 external paid host, cheapest listing $0.80 → one request at $0.80", async () => {
  const rows = await runWeeklyRetest({ price: "800000", grantClass: externalPaidClass() });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.amountUnits, "800000");
});

test("#3 external paid host, cheapest listing $1.20 → no request", async () => {
  const rows = await runWeeklyRetest({ price: "1200000", grantClass: externalPaidClass() });
  assert.equal(rows.length, 0);
});

test("#4 own-wallet grant host, cheapest listing $0.80 → no request ($0.25 cap)", async () => {
  const rows = await runWeeklyRetest({ price: "800000", grantClass: ownClass() });
  assert.equal(rows.length, 0);
});

test("#5 grant missing ledger link → falls back to $0.25 cap", async () => {
  const rows = await runWeeklyRetest({ price: "800000", grantClass: missingLedgerClass() });
  assert.equal(rows.length, 0);
});

test("#6 caller maxUnits $0.50, external grant, cheapest $0.80 → no request", async () => {
  const rows = await runWeeklyRetest({
    price: "800000",
    grantClass: externalPaidClass(),
    maxUnits: 500_000n,
  });
  assert.equal(rows.length, 0);
});