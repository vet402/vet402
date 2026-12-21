import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SELLER_PLAN_PRIORITY_SLOTS_PER_RUN } from "@/lib/observatory/seller-retest";
import type { SellerRetestRequest } from "@/lib/observatory/seller-retest-requests";
import { MAX_PER_PURCHASE_UNITS } from "@/lib/observatory/max-purchase-units";
import {
  openHandRetestHosts,
  pickSellerPlanWeeklyRetestHosts,
  sellerPlanHostsWithRecentPurchaseAttempt,
  sellerPlanWeeklyRetestRequests,
  sellerPlanWeeklyRequestId,
  sellerPlanWeeklyWeekIndex,
  SELLER_PLAN_WEEKLY_PERIOD_MS,
  SELLER_PLAN_WEEKLY_REQUEST_PREFIX,
  SELLER_PLAN_WEEKLY_MAX_UNITS,
  sellerPlanWeeklyBuyDue,
  sellerPlanWeeklyDayOffsetInWeek,
  sellerPlanWeeklyL1RunSlotIndex,
  sellerPlanWeeklyRunSlotOnDueDay,
  sellerPlanWeeklySchedulingPepper,
  sellerPlanWeeklyWeekStartMs,
} from "@/lib/observatory/seller-plan-weekly-retest";

/** 試験用の週次スケジュール塩（本番の鍵は読まない）。 */
const TEST_SCHEDULING_PEPPER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

/** 台帳が無い付与（週次上限 $0.25 のまま）。 */
function undeterminedGrantClass(host: string) {
  return [{ host, own: false, has_seller_plan_ledger: false }];
}

const HOST_A = "alpha.example";
const HOST_B = "beta.example";
const HOST_C = "gamma.example";
const TODAY = "2026-12-16";
const PERIOD_START_MS = Date.parse("2026-01-01T00:00:00.000Z");
const PERIOD_KEY = String(PERIOD_START_MS + 30 * 24 * 60 * 60 * 1000);

/** 週次が載る nowMs と todayUtc（抽選日・秘密決めの L1 回に合わせる）。 */
function weeklyDueNow(periodStartMs: number, host: string, periodKey: string, weekIndex: number): {
  nowMs: number;
  todayUtc: string;
} {
  const dayOffset = sellerPlanWeeklyDayOffsetInWeek(host, periodKey, weekIndex, TEST_SCHEDULING_PEPPER);
  const runSlot = sellerPlanWeeklyRunSlotOnDueDay(host, periodKey, weekIndex, TEST_SCHEDULING_PEPPER);
  assert.ok(dayOffset !== null && runSlot !== null);
  const weekStart = sellerPlanWeeklyWeekStartMs(periodStartMs, weekIndex);
  const base = {
    host,
    periodKey,
    weekIndex,
    periodStartMs,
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

/** 枠週の最終 UTC 日・昼過ぎ（抽選日より後の host は catch-up でどの L1 回でも可）。 */
function weeklyCatchUpLastDay(
  periodStartMs: number,
  weekIndex: number,
): { nowMs: number; todayUtc: string } {
  const weekStart = sellerPlanWeeklyWeekStartMs(periodStartMs, weekIndex);
  const dayStartMs = weekStart + 6 * 24 * 60 * 60 * 1000;
  return {
    todayUtc: new Date(dayStartMs).toISOString().slice(0, 10),
    nowMs: dayStartMs + 14 * 60 * 60 * 1000,
  };
}

function hostsWithDayOffsetAtMost(
  count: number,
  periodKey: string,
  weekIndex: number,
  maxOffset: number,
): string[] {
  const out: string[] = [];
  for (let i = 0; out.length < count && i < 20_000; i++) {
    const host = `plan${i}.example`;
    const off = sellerPlanWeeklyDayOffsetInWeek(host, periodKey, weekIndex, TEST_SCHEDULING_PEPPER);
    if (off !== null && off <= maxOffset) out.push(host);
  }
  assert.equal(out.length, count);
  return out;
}

function hand(id: string, host: string): SellerRetestRequest {
  return {
    id,
    requestedOn: TODAY,
    sellerDomain: host,
    url: `https://${host}/`,
    method: "GET",
    network: "eip155:8453",
    payTo: "0x1111111111111111111111111111111111111111",
    expiresOn: "2027-01-16",
  };
}

test("pickSellerPlanWeeklyRetestHosts: skips hosts with a purchase attempt in the last 7 days", () => {
  const picks = pickSellerPlanWeeklyRetestHosts({
    planHosts: [HOST_A, HOST_B],
    hostsWithPurchaseWithinWindow: new Set([HOST_A]),
    openHandHosts: new Set(),
    maxHosts: 5,
  });
  assert.deepEqual(picks, [HOST_B]);
});

test("pickSellerPlanWeeklyRetestHosts: includes hosts with no recent purchase", () => {
  const picks = pickSellerPlanWeeklyRetestHosts({
    planHosts: [HOST_B, HOST_A],
    hostsWithPurchaseWithinWindow: new Set(),
    openHandHosts: new Set(),
    maxHosts: 5,
  });
  assert.deepEqual(picks, [HOST_A, HOST_B]);
});

test("pickSellerPlanWeeklyRetestHosts: empty when maxHosts is 0 (slot budget exhausted)", () => {
  const picks = pickSellerPlanWeeklyRetestHosts({
    planHosts: [HOST_A],
    hostsWithPurchaseWithinWindow: new Set(),
    openHandHosts: new Set(),
    maxHosts: 0,
  });
  assert.deepEqual(picks, []);
});

test("pickSellerPlanWeeklyRetestHosts: does not exceed maxHosts", () => {
  const picks = pickSellerPlanWeeklyRetestHosts({
    planHosts: [HOST_C, HOST_B, HOST_A],
    hostsWithPurchaseWithinWindow: new Set(),
    openHandHosts: new Set(),
    maxHosts: 2,
  });
  assert.deepEqual(picks, [HOST_A, HOST_B]);
});

test("pickSellerPlanWeeklyRetestHosts: skips hosts with an open manual request", () => {
  const picks = pickSellerPlanWeeklyRetestHosts({
    planHosts: [HOST_A, HOST_B],
    hostsWithPurchaseWithinWindow: new Set(),
    openHandHosts: new Set([HOST_B]),
    maxHosts: 5,
  });
  assert.deepEqual(picks, [HOST_A]);
});

test("openHandRetestHosts: completed or attempted-today manual requests do not block weekly", () => {
  const catalog = [hand("open", HOST_A), hand("done", HOST_B), hand("today", HOST_C)];
  const open = openHandRetestHosts(catalog, new Set(["done"]), new Set(["today"]), TODAY);
  assert.deepEqual([...open].sort(), [HOST_A]);
});

test("sellerPlanWeeklyRetestRequests picks the cheapest buyable listing", async () => {
  let n = 0;
  const db = {
    async execute() {
      n++;
      if (n === 1) return [];
      if (n === 2) {
        return [
          {
            host: HOST_A,
            period_key: PERIOD_KEY,
            period_start_ms: String(PERIOD_START_MS),
            ends_on: "2027-01-01",
          },
        ];
      }
      if (n === 3) return undeterminedGrantClass(HOST_A);
      return [
        {
          resource_url: `https://${HOST_A}/cheap`,
          pay_to: "0x2222222222222222222222222222222222222222",
          price_amount: "2500",
        },
      ];
    },
  };
  const weekIndex = sellerPlanWeeklyWeekIndex(PERIOD_START_MS, Date.parse("2026-06-15T12:00:00.000Z"));
  const { nowMs, todayUtc } = weeklyDueNow(PERIOD_START_MS, HOST_A, PERIOD_KEY, weekIndex);
  const rows = await sellerPlanWeeklyRetestRequests(db, new Set([HOST_A]), [], MAX_PER_PURCHASE_UNITS, new Set(), {
    nowMs,
    todayUtc,
    schedulingPepper: TEST_SCHEDULING_PEPPER,
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.url, `https://${HOST_A}/cheap`);
  assert.equal(rows[0]!.amountUnits, "2500");
  assert.equal(rows[0]!.requestedBy, "vet402");
  assert.match(rows[0]!.id, new RegExp(`^${SELLER_PLAN_WEEKLY_REQUEST_PREFIX}${HOST_A}:`));
  assert.equal(n, 4);
});

test("sellerPlanWeeklyRetestRequests never queues a listing above the $0.25 weekly cap when grant class is undetermined", async () => {
  let n = 0;
  const db = {
    async execute() {
      n++;
      if (n === 1) return [];
      if (n === 2) {
        return [
          {
            host: HOST_A,
            period_key: PERIOD_KEY,
            period_start_ms: String(PERIOD_START_MS),
            ends_on: "2027-01-01",
          },
        ];
      }
      if (n === 3) return undeterminedGrantClass(HOST_A);
      return [
        {
          resource_url: `https://${HOST_A}/cheap`,
          pay_to: "0x2222222222222222222222222222222222222222",
          price_amount: "250001",
        },
      ];
    },
  };
  const weekIndex = sellerPlanWeeklyWeekIndex(PERIOD_START_MS, Date.parse("2026-06-15T12:00:00.000Z"));
  const { nowMs, todayUtc } = weeklyDueNow(PERIOD_START_MS, HOST_A, PERIOD_KEY, weekIndex);
  const rows = await sellerPlanWeeklyRetestRequests(db, new Set([HOST_A]), [], MAX_PER_PURCHASE_UNITS, new Set(), {
    nowMs,
    todayUtc,
    schedulingPepper: TEST_SCHEDULING_PEPPER,
  });
  assert.equal(SELLER_PLAN_WEEKLY_MAX_UNITS, 250_000n);
  assert.equal(rows.length, 0);
});

test("sellerPlanWeeklyRetestRequests respects SELLER_PLAN_PRIORITY_SLOTS_PER_RUN per run", async () => {
  const periodStartMs = 1_690_000_000_000;
  const weekIndex = sellerPlanWeeklyWeekIndex(periodStartMs, Date.parse("2026-06-15T12:00:00.000Z"));
  const periodKey = String(1_700_000_000_000);
  const hosts = hostsWithDayOffsetAtMost(
    SELLER_PLAN_PRIORITY_SLOTS_PER_RUN + 2,
    periodKey,
    weekIndex,
    5,
  );
  let n = 0;
  const db = {
    async execute() {
      n++;
      if (n === 1) return [];
      if (n === 2) {
        return hosts.map((host) => ({
          host,
          period_key: periodKey,
          period_start_ms: String(periodStartMs),
          ends_on: "2027-01-01",
        }));
      }
      if (n === 3) return hosts.map((host) => ({ host, own: false, has_seller_plan_ledger: false }));
      return [
        {
          resource_url: "https://x/",
          pay_to: "0x3333333333333333333333333333333333333333",
          price_amount: "1000",
        },
      ];
    },
  };
  const { nowMs, todayUtc } = weeklyCatchUpLastDay(periodStartMs, weekIndex);
  const rows = await sellerPlanWeeklyRetestRequests(db, new Set(hosts), [], MAX_PER_PURCHASE_UNITS, new Set(), {
    nowMs,
    todayUtc,
    schedulingPepper: TEST_SCHEDULING_PEPPER,
  });
  assert.equal(rows.length, SELLER_PLAN_PRIORITY_SLOTS_PER_RUN);
  assert.equal(n, 3 + SELLER_PLAN_PRIORITY_SLOTS_PER_RUN);
});

test("sellerPlanWeeklyWeekIndex: each week in the plan period gets its own request id suffix", () => {
  const periodStart = Date.parse("2026-01-01T00:00:00.000Z");
  assert.equal(sellerPlanWeeklyWeekIndex(periodStart, periodStart), 0);
  assert.equal(sellerPlanWeeklyWeekIndex(periodStart, periodStart + SELLER_PLAN_WEEKLY_PERIOD_MS - 1), 0);
  assert.equal(sellerPlanWeeklyWeekIndex(periodStart, periodStart + SELLER_PLAN_WEEKLY_PERIOD_MS), 1);
  const id0 = sellerPlanWeeklyRequestId(HOST_A, "1735689600000", 0);
  const id1 = sellerPlanWeeklyRequestId(HOST_A, "1735689600000", 1);
  assert.notEqual(id0, id1);
  assert.match(id0, new RegExp(`^${SELLER_PLAN_WEEKLY_REQUEST_PREFIX}${HOST_A}:1735689600000:0$`));
});

test("sellerPlanWeeklyRetestRequests: completing week 0 does not block week 1 in the same period", async () => {
  const periodStart = Date.parse("2026-01-01T00:00:00.000Z");
  const periodKey = String(periodStart + 30 * 24 * 60 * 60 * 1000);
  const week0 = sellerPlanWeeklyRequestId(HOST_A, periodKey, 0);
  const week1Now = Date.parse("2026-01-08T12:00:00.000Z");
  let n = 0;
  const db = {
    async execute() {
      n++;
      if (n === 1) return [];
      if (n === 2) {
        return [
          {
            host: HOST_A,
            period_key: periodKey,
            period_start_ms: String(periodStart),
            ends_on: "2026-01-31",
          },
        ];
      }
      if (n === 3) return undeterminedGrantClass(HOST_A);
      return [
        {
          resource_url: `https://${HOST_A}/cheap`,
          pay_to: "0x2222222222222222222222222222222222222222",
          price_amount: "2500",
        },
      ];
    },
  };
  const week1Index = sellerPlanWeeklyWeekIndex(periodStart, week1Now);
  const due = weeklyDueNow(periodStart, HOST_A, periodKey, week1Index);
  const rows = await sellerPlanWeeklyRetestRequests(db, new Set([HOST_A]), [], MAX_PER_PURCHASE_UNITS, new Set([week0]), {
    nowMs: due.nowMs,
    todayUtc: due.todayUtc,
    schedulingPepper: TEST_SCHEDULING_PEPPER,
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.id, sellerPlanWeeklyRequestId(HOST_A, periodKey, 1));
});

test("sellerPlanWeeklyRetestRequests does not add weekly when a waitlist request is queued for that host", async () => {
  let n = 0;
  const db = {
    async execute() {
      n++;
      if (n === 1) return [];
      return [];
    },
  };
  const waitlist = hand("plan-waitlist:alpha.example:1", HOST_A);
  const rows = await sellerPlanWeeklyRetestRequests(db, new Set([HOST_A]), [], MAX_PER_PURCHASE_UNITS, new Set(), {
    catalogInRun: [waitlist],
    attemptedToday: new Set(),
    todayUtc: TODAY,
    schedulingPepper: TEST_SCHEDULING_PEPPER,
  });
  assert.equal(rows.length, 0);
  assert.equal(n, 1);
});

test("sellerPlanHostsWithRecentPurchaseAttempt counts only public-purchase-visible rows", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/observatory/seller-plan-weekly-retest.ts"), "utf8");
  const fn = src.slice(src.indexOf("export async function sellerPlanHostsWithRecentPurchaseAttempt"));
  const body = fn.slice(0, fn.indexOf("\nexport ", 1));
  assert.match(body, /publicPurchaseVisible\("pu"\)/);
});

test("sellerPlanWeeklyRetestRequests fills slots from later hosts when earlier alphabet hosts lack a listing", async () => {
  const hosts = ["aaa0.example", "aaa1.example", "aaa2.example", "aaa3.example", "aaa4.example", "zzz5.example"];
  let n = 0;
  let listingQueries = 0;
  const db = {
    async execute() {
      n++;
      if (n === 1) return [];
      if (n === 2) {
        return hosts.map((host, i) => ({
          host,
          period_key: String(1_700_000_000_000 + i),
          period_start_ms: String(1_690_000_000_000),
          ends_on: "2027-01-01",
        }));
      }
      if (n === 3) return hosts.map((host) => ({ host, own: false, has_seller_plan_ledger: false }));
      listingQueries++;
      if (listingQueries === 5) {
        return [
          {
            resource_url: "https://zzz5.example/cheap",
            pay_to: "0x3333333333333333333333333333333333333333",
            price_amount: "1000",
          },
        ];
      }
      return [];
    },
  };
  const periodStartMs = 1_690_000_000_000;
  const weekIndex = sellerPlanWeeklyWeekIndex(periodStartMs, Date.parse("2026-06-15T12:00:00.000Z"));
  const zzzPeriodKey = String(1_700_000_000_005);
  const { nowMs, todayUtc } = weeklyDueNow(periodStartMs, "zzz5.example", zzzPeriodKey, weekIndex);
  const rows = await sellerPlanWeeklyRetestRequests(db, new Set(hosts), [], MAX_PER_PURCHASE_UNITS, new Set(), {
    nowMs,
    todayUtc,
    schedulingPepper: TEST_SCHEDULING_PEPPER,
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.sellerDomain, "zzz5.example");
});

test("sellerPlanWeeklyDayOffsetInWeek: week index changes the due day within the period week", () => {
  const host = HOST_A;
  const periodKey = PERIOD_KEY;
  const off0 = sellerPlanWeeklyDayOffsetInWeek(host, periodKey, 0, TEST_SCHEDULING_PEPPER);
  const off1 = sellerPlanWeeklyDayOffsetInWeek(host, periodKey, 1, TEST_SCHEDULING_PEPPER);
  assert.ok(off0 !== null && off0 >= 0 && off0 < 7);
  assert.ok(off1 !== null && off1 >= 0 && off1 < 7);
  assert.notEqual(off0, off1);
});

test("sellerPlanWeekly scheduling: different pepper changes the due day offset", () => {
  const pepperA = TEST_SCHEDULING_PEPPER;
  const pepperB = `${TEST_SCHEDULING_PEPPER.slice(0, -1)}b`;
  let found = false;
  for (let weekIndex = 0; weekIndex < 24; weekIndex++) {
    const a = sellerPlanWeeklyDayOffsetInWeek(HOST_A, PERIOD_KEY, weekIndex, pepperA);
    const b = sellerPlanWeeklyDayOffsetInWeek(HOST_A, PERIOD_KEY, weekIndex, pepperB);
    if (a !== b) {
      found = true;
      break;
    }
  }
  assert.ok(found, "expected some week index where peppers diverge");
});

test("sellerPlanWeekly scheduling: same host period week and pepper yield the same day offset", () => {
  const a = sellerPlanWeeklyDayOffsetInWeek(HOST_A, PERIOD_KEY, 2, TEST_SCHEDULING_PEPPER);
  const b = sellerPlanWeeklyDayOffsetInWeek(HOST_A, PERIOD_KEY, 2, TEST_SCHEDULING_PEPPER);
  assert.equal(a, b);
});

test("sellerPlanWeekly scheduling: null pepper yields no day offset and no weekly rows", async () => {
  assert.equal(sellerPlanWeeklyDayOffsetInWeek(HOST_A, PERIOD_KEY, 0, null), null);
  const db = { async execute() { return []; } };
  const rows = await sellerPlanWeeklyRetestRequests(db, new Set([HOST_A]), [], MAX_PER_PURCHASE_UNITS, new Set(), {
    schedulingPepper: null,
    todayUtc: TODAY,
  });
  assert.equal(rows.length, 0);
});

test("sellerPlanWeekly scheduling: on the due UTC day only the hashed L1 run slot may queue", () => {
  const periodStart = PERIOD_START_MS;
  const periodKey = PERIOD_KEY;
  const weekIndex = 0;
  const dayOffset = sellerPlanWeeklyDayOffsetInWeek(HOST_A, periodKey, weekIndex, TEST_SCHEDULING_PEPPER)!;
  const runSlot = sellerPlanWeeklyRunSlotOnDueDay(HOST_A, periodKey, weekIndex, TEST_SCHEDULING_PEPPER)!;
  const dueDayUtc = new Date(
    sellerPlanWeeklyWeekStartMs(periodStart, weekIndex) + dayOffset * 24 * 60 * 60 * 1000,
  )
    .toISOString()
    .slice(0, 10);
  const slotMinutes = (24 * 60) / 8;
  const dueMs =
    Date.parse(`${dueDayUtc}T00:00:00.000Z`) + Math.floor(runSlot * slotMinutes + 1) * 60 * 1000;
  const wrongSlotMs =
    Date.parse(`${dueDayUtc}T00:00:00.000Z`) + Math.floor(((runSlot + 1) % 8) * slotMinutes + 1) * 60 * 1000;
  const base = {
    host: HOST_A,
    periodKey,
    weekIndex,
    periodStartMs: periodStart,
    todayUtc: dueDayUtc,
    schedulingPepper: TEST_SCHEDULING_PEPPER,
  };
  assert.equal(sellerPlanWeeklyL1RunSlotIndex(dueMs), runSlot);
  assert.ok(sellerPlanWeeklyBuyDue({ ...base, nowMs: dueMs }));
  assert.equal(sellerPlanWeeklyL1RunSlotIndex(wrongSlotMs), (runSlot + 1) % 8);
  assert.equal(sellerPlanWeeklyBuyDue({ ...base, nowMs: wrongSlotMs }), false);
});

test("sellerPlanWeeklyBuyDue: not due on the first UTC day of the plan week when offset is later", () => {
  const periodStart = PERIOD_START_MS;
  const periodKey = PERIOD_KEY;
  let weekIndex = 0;
  let offset = sellerPlanWeeklyDayOffsetInWeek(HOST_A, periodKey, weekIndex, TEST_SCHEDULING_PEPPER);
  while (offset === 0 && weekIndex < 12) {
    weekIndex++;
    offset = sellerPlanWeeklyDayOffsetInWeek(HOST_A, periodKey, weekIndex, TEST_SCHEDULING_PEPPER);
  }
  assert.ok(offset !== null && offset > 0, "fixture host should have a non-zero offset in some week");
  const weekStart = sellerPlanWeeklyWeekStartMs(periodStart, weekIndex);
  const firstUtc = new Date(weekStart).toISOString().slice(0, 10);
  assert.equal(
    sellerPlanWeeklyBuyDue({
      host: HOST_A,
      periodKey,
      weekIndex,
      periodStartMs: periodStart,
      todayUtc: firstUtc,
      nowMs: weekStart + 12 * 60 * 60 * 1000,
      schedulingPepper: TEST_SCHEDULING_PEPPER,
    }),
    false,
  );
});

test("sellerPlanWeeklyRetestRequests reads scheduling pepper via blind wallet env name", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/observatory/seller-plan-weekly-retest.ts"), "utf8");
  assert.match(src, /BLIND_WALLET_KEY_ENV/);
  assert.match(src, /normalizeObservatoryPrivateKey/);
  assert.doesNotMatch(src, /console\./);
  assert.equal(sellerPlanWeeklySchedulingPepper(process.env, null), null);
});

test("l1-runner: plan-weekly purchases carry sellerRequest and cannot enter the blind sample; paid priority retest still cannot", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/observatory/l1-runner.ts"), "utf8");
  const lane = src.slice(src.indexOf("planWeeklyRequests"), src.indexOf("// END seller_request_lane"));
  assert.match(lane, /SELLER_PLAN_WEEKLY_REQUEST_PREFIX/);
  assert.match(lane, /priorityRetestId/);
  assert.match(lane, /sellerRequest:\s*extras\.sellerRequest/);
  const blind = src.slice(src.indexOf("const blindSampleAllowed"), src.indexOf("const blindSampleAllowed") + 420);
  assert.match(blind, /l1CandidateMayEnterBlindSample/);
  assert.match(blind, /sellerRequest:\s*candidate\.sellerRequest/);
  assert.match(blind, /SELLER_PLAN_WEEKLY_REQUEST_PREFIX/);
});

test("l1-runner: catalog purchases still use blind sampling (unchanged by weekly seller-plan lane)", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/observatory/l1-runner.ts"), "utf8");
  const purchaseOne = src.slice(src.indexOf("async function purchaseOne"), src.indexOf("async function purchaseOne") + 12_000);
  assert.match(purchaseOne, /blindSampleHit/);
});

test("decision facts do not special-case plan-weekly vs blind purchases", () => {
  const sellerFacts = readFileSync(join(process.cwd(), "src/lib/decision/seller-facts.ts"), "utf8");
  const l1Window = readFileSync(join(process.cwd(), "src/lib/decision/l1-window-purchases.ts"), "utf8");
  assert.doesNotMatch(sellerFacts, /plan-weekly/);
  assert.doesNotMatch(l1Window, /plan-weekly/);
});

test("sellerPlanWeeklyRetestRequests does not add weekly when a manual request is still open on that host", async () => {
  let n = 0;
  const db = {
    async execute() {
      n++;
      if (n === 1) return [];
      return [];
    },
  };
  const rows = await sellerPlanWeeklyRetestRequests(
    db,
    new Set([HOST_A]),
    [hand("manual", HOST_A)],
    MAX_PER_PURCHASE_UNITS,
    new Set(),
    { attemptedToday: new Set(), todayUtc: TODAY, schedulingPepper: TEST_SCHEDULING_PEPPER },
  );
  assert.equal(rows.length, 0);
  assert.equal(n, 1);
});