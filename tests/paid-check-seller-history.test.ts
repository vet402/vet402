// Paid /check seller verdict history (no DB).
import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest, NextResponse } from "next/server";
import { enrichPaidCheckResponse } from "@/lib/paid-check/enrich-response";
import { handleCheck } from "@/lib/api/check-handler";
import { CHECK_SELLER_WATCH_HINT } from "@/lib/api/check-seller-watch-hint";
import { checkSeller, type McpDeps } from "@/lib/mcp/tools";

const NOW = new Date("2026-12-10T00:00:00.000Z");
const URL = "https://api.example.org/x";

function fakeDeps(found: boolean): McpDeps {
  return {
    now: () => NOW,
    resolve: (async () =>
      found
        ? {
            resource: {
              observatory_id: "00000000-0000-0000-0000-000000000001",
              canonical_url: URL,
              method: "GET",
            },
            endpoints: [],
          }
        : { resource: null, endpoints: [] }) as unknown as McpDeps["resolve"],
    decide: (async () => null) as unknown as McpDeps["decide"],
    l1Purchases: async () => [],
    sellerPage: {} as McpDeps["sellerPage"],
    hostExtras: async () => ({}) as never,
  } as unknown as McpDeps;
}

const SAMPLE_HISTORY = {
  changes: [{ at: "2026-12-09T12:00:00.000Z", from: "fail", to: "pass", reason: "reverify" }],
  window: { days: 366 },
  asOf: NOW.toISOString(),
};

test("enrich adds history on paid 200 without altering check fields", async () => {
  const inner = NextResponse.json(
    { canonical_url: URL, not_in_catalog: false, recommendation: "ALLOW" },
    { status: 200, headers: { "content-type": "application/json" } },
  );
  const req = new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(URL)}`);
  const res = await enrichPaidCheckResponse(inner, req, {
    readHistory: async () => SAMPLE_HISTORY,
    now: () => NOW,
  });
  const body = await res.json();
  assert.deepEqual(body.history, SAMPLE_HISTORY);
  assert.equal(body.recommendation, "ALLOW");
  assert.equal("history" in (await inner.clone().json()), false);
});

test("enrich skips history on not_in_catalog and non-200", async () => {
  const req = new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(URL)}`);
  let res = await enrichPaidCheckResponse(
    NextResponse.json({ not_in_catalog: true, charged: false }, { status: 200 }),
    req,
    { readHistory: async () => SAMPLE_HISTORY },
  );
  assert.equal("history" in (await res.json()), false);
  res = await enrichPaidCheckResponse(NextResponse.json({ error: "x" }, { status: 402 }), req, {
    readHistory: async () => SAMPLE_HISTORY,
  });
  assert.equal(res.status, 402);
});

test("free GET /api/v1/check top-level key set is stable (no history)", async () => {
  process.env.PAID_CHANGE_NOTIFY = "1";
  const deps = fakeDeps(false);
  const res = await handleCheck(new Request(`https://vet402.com/api/v1/check?url=${encodeURIComponent(URL)}`), deps);
  const keys = Object.keys(await res.json()).sort();
  // Frozen from origin/main handleCheck for not_in_catalog (2026-12-10). Paid /check must not change this set.
  const expected = [
    "alternatives",
    "as_of",
    "canonical_url",
    "delivery",
    "diagnose_url",
    "evidence_age",
    "freshness",
    "inputShapeHash",
    "l0_status",
    "l1_purchases",
    "listing_sources",
    "method",
    "method_url",
    "next_action",
    "not_in_catalog",
    "note",
    "pay_to_flags",
    "reason_codes",
    "reasons",
    "recommendation",
    "record_url",
    "refunds",
    "rules_version",
    "same_host_listings",
    "spending_halted",
    "truncated",
    "verified_pay_to_by_network",
    "verified_terms",
    "watch",
  ];
  assert.deepEqual(keys, expected);
  assert.equal(keys.includes("history"), false);
});

test("keyless check watch carries signup URL and POST example", async () => {
  process.env.PAID_CHANGE_NOTIFY = "1";
  const deps = fakeDeps(false);
  const body = await (await handleCheck(new Request(`https://vet402.com/api/v1/check?url=${encodeURIComponent(URL)}`), deps)).json();
  assert.deepEqual(body.watch, CHECK_SELLER_WATCH_HINT);
  assert.match(body.watch.signupUrl, /\/signup$/);
  assert.match(body.watch.watchlistPostExample, /POST/);
  assert.match(body.watch.watchlistPostExample, /targetType/);
  assert.equal(body.watch.freeSellerHosts, 3);
  const mcp = await checkSeller(deps, { url: URL });
  assert.deepEqual(mcp.watch, CHECK_SELLER_WATCH_HINT);
});