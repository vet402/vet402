// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-p1-3-rk-findings.test.ts
// Reproductions from p13fix_r_k.out high 1-3 and medium 1-2. Expected values follow the decision table.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { BASE_USDC } from "@/lib/observatory/x402-payer";
import { attachSafePayProtect, evaluateProtectPlan, resolveProtectPlanAmount } from "@/lib/protect/safe-pay-plan-protect";
import { safePayPlanOf } from "@/lib/mcp/tools";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";

const PAY_A = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const PAY_B = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const PUBLIC = [{ address: "93.184.216.34", family: 4 as const }];

const saved: Record<string, string | undefined> = {};

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const k of Object.keys(saved)) delete saved[k];
});

function setEnv(key: string, value: string | undefined) {
  if (!(key in saved)) saved[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

const ARBITRUM_USDC = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";

function accept(amount: string, payTo: string, network = "eip155:8453", asset = BASE_USDC) {
  return { scheme: "exact", network, amount, asset, payTo };
}

function stubSeller(): CheckSellerOutput {
  return {
    evidence_age: null,
    canonical_url: "https://seller.example/v1",
    method: "GET",
    not_in_catalog: false,
    recommendation: "ALLOW",
    reason_codes: [],
    reasons: [],
    refunds: null,
    delivery: null,
    l0_status: "pass",
    verified_terms: null,
    verified_pay_to_by_network: [],
    pay_to_flags: [],
    spending_halted: null,
    alternatives: [],
    same_host_listings: [],
    same_resource_listings: [],
    diagnose_url: null,
    record_url: null,
    inputShapeHash: null,
    rules_version: "2026-12-12.3",
    as_of: "2026-01-01T00:00:00.000Z",
    watch_hint: null,
  } as unknown as CheckSellerOutput;
}

function liveDeps(accepts: unknown[]) {
  return {
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          x402Version: 2,
          resource: { url: "https://seller.example/v1" },
          accepts,
        }),
        { status: 402, headers: { "content-type": "application/json" } },
      ),
    resolve: async () => PUBLIC,
    dbPresent: false,
    catalogLookup: async () => "absent" as const,
  };
}

test("r_k high1: same USD with different payTo is unverified and does not protect-pay", async () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const resolved = await resolveProtectPlanAmount(
    "https://seller.example/v1",
    "GET",
    { suggested_max_usd: null, pay_to: null, network: "eip155:8453" },
    null,
    liveDeps([accept("1000000", PAY_A), accept("1000000", PAY_B)]),
  );
  assert.equal(resolved.amountStatus, "unverified");
  assert.equal(resolved.amountUsd, null);

  const out = evaluateProtectPlan({
    recommendation: "ALLOW",
    registered: true,
    amountUsd: resolved.amountUsd,
    amountStatus: resolved.amountStatus,
    sessionEconomicOk: true,
    planUrl: "https://seller.example/v1",
  });
  assert.equal(out.protect.available, false);
  assert.equal(out.protect.reason_code, "amount_unverified");
  assert.equal(out.next_action.action_kind, "abort");
  assert.notEqual(out.next_action.action_kind, "call_sdk_protect_pay");
  assert.equal(out.next_action.sdk_call, null);
});

test("r_k high1: same USD on two networks with missing plan network is unverified", async () => {
  const resolved = await resolveProtectPlanAmount(
    "https://seller.example/v1",
    "GET",
    { suggested_max_usd: null, pay_to: PAY_A, network: null },
    null,
    liveDeps([
      accept("1000000", PAY_A, "eip155:8453"),
      accept("1000000", PAY_A, "eip155:42161", ARBITRUM_USDC),
    ]),
  );
  assert.equal(resolved.amountStatus, "unverified");
  assert.equal(resolved.amountUsd, null);

  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const seller = stubSeller();
  const url = "https://seller.example/v1";
  const plan = { ...safePayPlanOf(url, seller), suggested_max_usd: null, pay_to: PAY_A, network: null };
  const out = await attachSafePayProtect(url, plan, seller, {
    registry: { ok: true, active: new Map([["seller.example", PAY_A]]) },
    liveDeps: liveDeps([
      accept("1000000", PAY_A, "eip155:8453"),
      accept("1000000", PAY_A, "eip155:42161", ARBITRUM_USDC),
    ]),
  });
  assert.equal(out.protect.available, false);
  assert.equal(out.protect.reason_code, "amount_unverified");
  assert.equal(out.next_action.action_kind, "abort");
  assert.notEqual(out.next_action.action_kind, "call_sdk_protect_pay");
  assert.equal(out.next_action.sdk_call, null);
});

test("r_k high2: unverified amount protect.reason_code is amount_unverified not session_uneconomic", () => {
  const out = evaluateProtectPlan({
    recommendation: "ALLOW",
    registered: true,
    amountUsd: null,
    amountStatus: "unverified",
    planUrl: "https://seller.example/v1",
  });
  assert.equal(out.protect.reason_code, "amount_unverified");
  assert.notEqual(out.protect.reason_code, "session_uneconomic");
  assert.equal(out.protect.protect_error_code, null);
  assert.equal(out.next_action.action_kind, "abort");
  assert.equal(out.next_action.reason_code, "amount_unverified");
});

test("r_k high2: unreadable registry protect.reason_code is bridge_unavailable", () => {
  const out = evaluateProtectPlan({
    recommendation: "ALLOW",
    registered: false,
    registryUnreadable: true,
    amountUsd: 2,
    planUrl: "https://seller.example/v1",
  });
  assert.equal(out.protect.reason_code, "bridge_unavailable");
  assert.notEqual(out.protect.reason_code, "session_uneconomic");
  assert.equal(out.next_action.reason_code, "bridge_unavailable");
  assert.equal(out.next_action.action_kind, "abort");
});

test("r_k high3: catalog-out WARN is not_in_catalog not warn_unprotected", () => {
  const out = evaluateProtectPlan({
    recommendation: "WARN",
    notInCatalog: true,
    registered: true,
    amountUsd: 2,
    planUrl: "https://unknown.example/v1",
  });
  assert.equal(out.protect.reason_code, "not_in_catalog");
  assert.notEqual(out.protect.reason_code, "warn_unprotected");
  assert.equal(out.protect.protect_error_code, null);
  assert.equal(out.next_action.action_kind, "abort");
  assert.equal(out.next_action.reason_code, "not_in_catalog");
});

test("r_k medium1: amount 0 is invalid_amount_usd not below_single_min", () => {
  const out = evaluateProtectPlan({
    recommendation: "ALLOW",
    registered: true,
    amountUsd: 0,
    amountStatus: "known",
    planUrl: "https://seller.example/v1",
  });
  assert.equal(out.protect.available, false);
  assert.equal(out.protect.reason_code, "invalid_amount_usd");
  assert.notEqual(out.protect.reason_code, "below_single_min");
  assert.equal(out.next_action.action_kind, "abort");
  assert.equal(out.next_action.reason_code, "invalid_amount_usd");
  assert.equal(out.next_action.sdk_call, null);
  assert.equal(out.protect.protect_error_code, null);
});

test("r_k medium2: catalog-out ALLOW and null are not_in_catalog not seller_not_registered", () => {
  for (const recommendation of ["ALLOW", null] as const) {
    const out = evaluateProtectPlan({
      recommendation,
      notInCatalog: true,
      registered: true,
      amountUsd: 2,
      planUrl: "https://unknown.example/v1",
    });
    assert.equal(out.protect.reason_code, "not_in_catalog", String(recommendation));
    assert.notEqual(out.protect.reason_code, "seller_not_registered", String(recommendation));
    assert.equal(out.next_action.reason_code, "not_in_catalog", String(recommendation));
    assert.equal(out.next_action.action_kind, "abort", String(recommendation));
  }
});
