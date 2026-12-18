// 売り手枠の週次測り直しが、宣言から本文を送れる POST も選べるか。
// 本文の実値は declared_input に残らない（declared-input-summary.ts）。依頼に本文を先に書くと、
// L1 は 402 の宣言より依頼の本文を優先し、違えば seller_request_body_mismatch で買わない。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { PgDialect } from "drizzle-orm/pg-core";

import { SELLER_PLAN_NOT_LISTED_DETAIL, handleSellerPlan, type SellerPlanDeps } from "@/lib/billing/seller-plan-core";
import { createMemorySellerPlanStore } from "@/lib/billing/seller-plan-memory";
import { createPgSellerPlanStore } from "@/lib/billing/seller-plan-pg";
import { declaredRequestBodyFromDoc } from "@/lib/observatory/declared-input-rules";
import { declaredInputBodySql } from "@/lib/observatory/declared-input-summary";
import {
  sellerPlanWeeklyBuyDue,
  sellerPlanWeeklyDayOffsetInWeek,
  sellerPlanWeeklyL1RunSlotIndex,
  sellerPlanWeeklyRequestId,
  sellerPlanWeeklyRetestRequests,
  sellerPlanWeeklyRunSlotOnDueDay,
  sellerPlanWeeklyWeekIndex,
  sellerPlanWeeklyWeekStartMs,
  SELLER_PLAN_WEEKLY_MAX_UNITS,
} from "@/lib/observatory/seller-plan-weekly-retest";
import {
  sellerPlanBuyableListingOrderSql,
  sellerPlanBuyableListingWhere,
  sellerPlanWaitlistRetestRequests,
} from "@/lib/observatory/seller-plan-retest-waitlist";
import { SELLER_PLAN_PATH } from "@/lib/billing/seller-plan-terms";
import { MAX_PER_PURCHASE_UNITS } from "@/lib/observatory/max-purchase-units";

const PEPPER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const PERIOD_START_MS = Date.parse("2026-01-01T00:00:00.000Z");
const PERIOD_KEY = String(PERIOD_START_MS + 30 * 24 * 60 * 60 * 1000);
const PAY_TO = "0x2222222222222222222222222222222222222222";
const DECLARED = { query: "empty", body: "declared" };
const EMPTY_INPUT = { query: "empty", body: "empty" };

function due(host: string): { nowMs: number; todayUtc: string } {
  const weekIndex = sellerPlanWeeklyWeekIndex(PERIOD_START_MS, Date.parse("2026-06-15T12:00:00.000Z"));
  const dayOffset = sellerPlanWeeklyDayOffsetInWeek(host, PERIOD_KEY, weekIndex, PEPPER);
  const runSlot = sellerPlanWeeklyRunSlotOnDueDay(host, PERIOD_KEY, weekIndex, PEPPER);
  assert.ok(dayOffset !== null && runSlot !== null);
  const weekStart = sellerPlanWeeklyWeekStartMs(PERIOD_START_MS, weekIndex);
  for (let d = dayOffset; d < 7; d++) {
    const dayStartMs = weekStart + d * 24 * 60 * 60 * 1000;
    const todayUtc = new Date(dayStartMs).toISOString().slice(0, 10);
    for (let minute = 0; minute < 24 * 60; minute++) {
      const nowMs = dayStartMs + minute * 60 * 1000;
      if (d === dayOffset && sellerPlanWeeklyL1RunSlotIndex(nowMs) !== runSlot) continue;
      if (
        sellerPlanWeeklyBuyDue({
          host,
          periodKey: PERIOD_KEY,
          weekIndex,
          periodStartMs: PERIOD_START_MS,
          todayUtc,
          nowMs,
          schedulingPepper: PEPPER,
        })
      ) {
        return { nowMs, todayUtc };
      }
    }
  }
  assert.fail("due run");
}

function weeklyDb(listing: Record<string, unknown> | null) {
  let n = 0;
  return {
    async execute() {
      n++;
      if (n === 1) return [];
      if (n === 2) {
        return [
          {
            host: listing ? String(listing.host ?? "") : "",
            period_key: PERIOD_KEY,
            period_start_ms: String(PERIOD_START_MS),
            ends_on: "2027-01-01",
          },
        ];
      }
      return listing ? [listing] : [];
    },
  };
}

async function weekly(host: string, listing: Record<string, unknown> | null) {
  const when = due(host);
  return sellerPlanWeeklyRetestRequests(weeklyDb({ ...listing, host }), new Set([host]), [], MAX_PER_PURCHASE_UNITS, new Set(), {
    nowMs: when.nowMs,
    todayUtc: when.todayUtc,
    schedulingPepper: PEPPER,
  });
}

test("GET-only host still queues one GET request and no body", async () => {
  const host = "get-only.example";
  const rows = await weekly(host, {
    resource_url: `https://${host}/cheap`,
    pay_to: PAY_TO,
    price_amount: "2500",
    method: "GET",
    declared_input: null,
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.method, "GET");
  assert.equal(rows[0]!.body, undefined);
  assert.equal(rows[0]!.url, `https://${host}/cheap`);
  assert.equal(rows[0]!.payTo, PAY_TO);
  assert.equal(rows[0]!.network, "eip155:8453");
  assert.equal(rows[0]!.amountUnits, "2500");
  assert.equal(rows[0]!.id, sellerPlanWeeklyRequestId(host, PERIOD_KEY, sellerPlanWeeklyWeekIndex(PERIOD_START_MS, Date.parse("2026-06-15T12:00:00.000Z"))));
});

test("POST-only host with declared_input body declared queues one POST and does not pin a body", async () => {
  const host = "post-declared.example";
  const fromSummary = declaredRequestBodyFromDoc(DECLARED);
  assert.equal(fromSummary.source, "empty");
  assert.equal(fromSummary.body, "{}");
  const rows = await weekly(host, {
    resource_url: `https://${host}/work`,
    pay_to: PAY_TO,
    price_amount: "4000",
    method: "POST",
    declared_input: DECLARED,
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.method, "POST");
  assert.equal(rows[0]!.body, undefined);
  assert.equal(rows[0]!.url, `https://${host}/work`);
  assert.equal(rows[0]!.amountUnits, "4000");
  assert.equal(rows[0]!.payTo, PAY_TO);
});

test("POST-only host with no declaration queues nothing", async () => {
  const host = "post-bare.example";
  const rows = await weekly(host, {
    resource_url: `https://${host}/work`,
    pay_to: PAY_TO,
    price_amount: "1000",
    method: "POST",
    declared_input: null,
    declared_schema: { properties: { input: { properties: { body: { type: "object" } } } } },
  });
  assert.equal(rows.length, 0);
  const emptyFlag = await weekly(host, {
    resource_url: `https://${host}/work`,
    pay_to: PAY_TO,
    price_amount: "1000",
    method: "POST",
    declared_input: EMPTY_INPUT,
  });
  assert.equal(emptyFlag.length, 0);
});

test("buyable order keeps cheapest-first inside GET and places GET ahead of POST", () => {
  const weeklySrc = readFileSync(join(process.cwd(), "src/lib/observatory/seller-plan-weekly-retest.ts"), "utf8");
  const waitlistSrc = readFileSync(join(process.cwd(), "src/lib/observatory/seller-plan-retest-waitlist.ts"), "utf8");
  for (const src of [weeklySrc, waitlistSrc]) {
    assert.match(src, /sellerPlanBuyableListingOrderSql\(\)/);
  }
  const dialect = new PgDialect();
  const order = dialect.sqlToQuery(sellerPlanBuyableListingOrderSql()).sql;
  const getFirst = order.indexOf("THEN 0 ELSE 1");
  const price = order.indexOf("price_amount::numeric");
  assert.ok(getFirst !== -1 && price !== -1 && getFirst < price);
  assert.match(order, /coalesce\(upper\(e\.method\), 'GET'\) = 'GET'/);
  assert.match(order, /e\.resource_key/);
});

test("POST priced above the $0.25 weekly cap queues nothing", async () => {
  const host = "post-dear.example";
  assert.equal(SELLER_PLAN_WEEKLY_MAX_UNITS, 250_000n);
  const rows = await weekly(host, {
    resource_url: `https://${host}/work`,
    pay_to: PAY_TO,
    price_amount: "250001",
    method: "POST",
    declared_input: DECLARED,
  });
  assert.equal(rows.length, 0);
});

test("buyable SQL admits GET and POST only when declared_input records a sendable body", () => {
  const dialect = new PgDialect();
  const compiled = dialect.sqlToQuery(sellerPlanBuyableListingWhere("post-declared.example", SELLER_PLAN_WEEKLY_MAX_UNITS));
  const text = compiled.sql;
  const params = compiled.params.map(String);
  assert.match(text, /e\.method IS NULL OR upper\(e\.method\) = 'GET'/);
  assert.ok(text.includes(`upper(e.method) = 'POST' AND ${declaredInputBodySql("e.declared_input")}`));
  assert.match(text, /price_amount::numeric END\) <= /);
  assert.match(text, /https:\/\/%/);
  assert.ok(params.includes("eip155:8453"));
  assert.ok(params.includes(SELLER_PLAN_WEEKLY_MAX_UNITS.toString()));
  assert.doesNotMatch(text, /upper\(e\.method\) = 'POST'(?! AND)/);
});

test("seller plan purchase refusal names GET and declared POST, and a listed host is not that refusal", async () => {
  const detail = SELLER_PLAN_NOT_LISTED_DETAIL;
  assert.match(detail, /\b(we|our|us)\b/);
  assert.equal(detail.includes("—"), false);
  assert.equal(detail.includes(";"), false);
  assert.match(detail, /GET/);
  assert.match(detail, /POST/);
  assert.match(detail, /declared a request body/);
  assert.match(detail, /USDC on Base/);
  assert.match(detail, /https/);
  assert.match(detail, /\$1\.00/);
  assert.equal(detail.includes("vet402"), false);

  const listedHost = "declared-post.example";
  const bareHost = "bare-post.example";
  const store = createMemorySellerPlanStore({
    now: () => Date.parse("2026-12-16T00:00:00.000Z"),
    listedHosts: [listedHost],
  });
  store.setReceipt("500000000", "2026-12-12T00:00:00.000Z");
  const deps: SellerPlanDeps = {
    store: Object.assign(store, { proven: async () => true }),
    nowMs: () => Date.parse("2026-12-16T00:00:00.000Z"),
    cdpConfigured: () => false,
    rateLimit: async () => ({ allowed: true, limit: 30, remaining: 30, resetAt: 0 }),
  };
  const bare = await handleSellerPlan(new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${bareHost}`), deps);
  assert.equal(bare.status, 404);
  assert.deepEqual(await bare.json(), { error: "host_not_listed", charged: false, detail });

  const listed = await handleSellerPlan(new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}?host=${listedHost}`), deps);
  const listedBody = (await listed.json()) as { error?: string };
  assert.notEqual(listed.status, 404);
  assert.notEqual(listedBody.error, "host_not_listed");

  const dialect = new PgDialect();
  let listedSql = "";
  const pg = createPgSellerPlanStore({
    async execute(q) {
      listedSql = dialect.sqlToQuery(q).sql;
      return [{ n: 1 }];
    },
  });
  assert.equal(await pg.listed(listedHost), true);
  assert.ok(listedSql.includes(declaredInputBodySql("e.declared_input")));
  assert.match(listedSql, /e\.method IS NULL OR upper\(e\.method\) = 'GET'/);
  assert.match(listedSql, /upper\(e\.method\) = 'POST'/);
});

test("waitlist uses the same call shape: declared POST is POST, undeclared POST is skipped", async () => {
  const host = "wait-post.example";
  const dbFor = (listing: Record<string, unknown> | null) => {
    let n = 0;
    return {
      async execute() {
        n++;
        if (n === 1) {
          return [
            {
              host,
              period_key: "1",
              ends_on: "2027-01-01",
              latest_on: "2026-12-01",
            },
          ];
        }
        return listing ? [listing] : [];
      },
    };
  };
  const declared = await sellerPlanWaitlistRetestRequests(
    dbFor({
      resource_url: `https://${host}/work`,
      pay_to: PAY_TO,
      price_amount: "1000",
      method: "POST",
      declared_input: DECLARED,
    }),
    new Set([host]),
    [],
    MAX_PER_PURCHASE_UNITS,
  );
  assert.equal(declared.length, 1);
  assert.equal(declared[0]!.method, "POST");
  assert.equal(declared[0]!.body, undefined);
  const bare = await sellerPlanWaitlistRetestRequests(
    dbFor({
      resource_url: `https://${host}/work`,
      pay_to: PAY_TO,
      price_amount: "1000",
      method: "POST",
      declared_input: null,
    }),
    new Set([host]),
    [],
    MAX_PER_PURCHASE_UNITS,
  );
  assert.equal(bare.length, 0);
});
