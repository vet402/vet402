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
} from "@/lib/observatory/seller-plan-weekly-retest";

const HOST_A = "alpha.example";
const HOST_B = "beta.example";
const HOST_C = "gamma.example";
const TODAY = "2026-12-16";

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
            period_key: "1735689600000",
            period_start_ms: "1733011200000",
            ends_on: "2027-01-01",
          },
        ];
      }
      return [
        {
          resource_url: `https://${HOST_A}/cheap`,
          pay_to: "0x2222222222222222222222222222222222222222",
          price_amount: "2500",
        },
      ];
    },
  };
  const rows = await sellerPlanWeeklyRetestRequests(db, new Set([HOST_A]), [], MAX_PER_PURCHASE_UNITS);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.url, `https://${HOST_A}/cheap`);
  assert.equal(rows[0]!.amountUnits, "2500");
  assert.equal(rows[0]!.requestedBy, "vet402");
  assert.match(rows[0]!.id, new RegExp(`^${SELLER_PLAN_WEEKLY_REQUEST_PREFIX}${HOST_A}:`));
  assert.equal(n, 3);
});

test("sellerPlanWeeklyRetestRequests never queues a listing above the $0.25 weekly cap", async () => {
  let n = 0;
  const db = {
    async execute() {
      n++;
      if (n === 1) return [];
      if (n === 2) {
        return [
          {
            host: HOST_A,
            period_key: "1735689600000",
            period_start_ms: "1733011200000",
            ends_on: "2027-01-01",
          },
        ];
      }
      return [
        {
          resource_url: `https://${HOST_A}/cheap`,
          pay_to: "0x2222222222222222222222222222222222222222",
          price_amount: "250001",
        },
      ];
    },
  };
  const rows = await sellerPlanWeeklyRetestRequests(db, new Set([HOST_A]), [], MAX_PER_PURCHASE_UNITS);
  assert.equal(SELLER_PLAN_WEEKLY_MAX_UNITS, 250_000n);
  assert.equal(rows.length, 0);
});

test("sellerPlanWeeklyRetestRequests respects SELLER_PLAN_PRIORITY_SLOTS_PER_RUN per run", async () => {
  const hosts = Array.from({ length: SELLER_PLAN_PRIORITY_SLOTS_PER_RUN + 2 }, (_, i) => `plan${i}.example`);
  let n = 0;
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
      return [
        {
          resource_url: "https://x/",
          pay_to: "0x3333333333333333333333333333333333333333",
          price_amount: "1000",
        },
      ];
    },
  };
  const rows = await sellerPlanWeeklyRetestRequests(db, new Set(hosts), [], MAX_PER_PURCHASE_UNITS);
  assert.equal(rows.length, SELLER_PLAN_PRIORITY_SLOTS_PER_RUN);
  assert.equal(n, 2 + SELLER_PLAN_PRIORITY_SLOTS_PER_RUN);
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
      return [
        {
          resource_url: `https://${HOST_A}/cheap`,
          pay_to: "0x2222222222222222222222222222222222222222",
          price_amount: "2500",
        },
      ];
    },
  };
  const rows = await sellerPlanWeeklyRetestRequests(db, new Set([HOST_A]), [], MAX_PER_PURCHASE_UNITS, new Set([week0]), {
    nowMs: week1Now,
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
      if (n >= 8) {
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
  const rows = await sellerPlanWeeklyRetestRequests(db, new Set(hosts), [], MAX_PER_PURCHASE_UNITS);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.sellerDomain, "zzz5.example");
});

test("l1-runner tags weekly seller purchases like priority retest for blind sampling", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/observatory/l1-runner.ts"), "utf8");
  const lane = src.slice(src.indexOf("planWeeklyRequests"), src.indexOf("// END seller_request_lane"));
  assert.match(lane, /SELLER_PLAN_WEEKLY_REQUEST_PREFIX/);
  assert.match(lane, /priorityRetestId/);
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
    { attemptedToday: new Set(), todayUtc: TODAY },
  );
  assert.equal(rows.length, 0);
  assert.equal(n, 1);
});