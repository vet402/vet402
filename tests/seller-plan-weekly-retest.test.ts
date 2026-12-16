import { test } from "node:test";
import assert from "node:assert/strict";
import { SELLER_PLAN_PRIORITY_SLOTS_PER_RUN } from "@/lib/observatory/seller-retest";
import type { SellerRetestRequest } from "@/lib/observatory/seller-retest-requests";
import { MAX_PER_PURCHASE_UNITS } from "@/lib/observatory/max-purchase-units";
import {
  openHandRetestHosts,
  pickSellerPlanWeeklyRetestHosts,
  sellerPlanWeeklyRetestRequests,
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