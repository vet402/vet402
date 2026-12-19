// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-p1-3-grok-findings.test.ts
// Reproductions from P13_grok.out — must fail before fixes, pass after.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { BASE_USDC } from "@/lib/observatory/x402-payer";
import {
  attachSafePayProtect,
  evaluateProtectBridgeUnavailable,
  evaluateProtectPlan,
  live402AmountUsdForPlan,
  resolveProtectPlanAmount,
} from "@/lib/protect/safe-pay-plan-protect";
import { safePayPlanOf } from "@/lib/mcp/tools";
import { SAFE_PAY_PROTECT_REASON_CODES } from "@/lib/mcp/schemas";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";
import { protectUnavailableBody, protectUnavailableRetryable } from "@/lib/protect/protect-unavailable";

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

function stubSeller(
  recommendation: "ALLOW" | "WARN" | "BLOCK" | null,
  overrides: Partial<CheckSellerOutput> = {},
): CheckSellerOutput {
  return {
    evidence_age: null,
    canonical_url: "https://unknown.example/v1",
    method: "GET",
    not_in_catalog: recommendation === null,
    recommendation,
    reason_codes: [],
    reasons: [],
    refunds: null,
    delivery: null,
    l0_status: "pass",
    verified_terms:
      recommendation === null
        ? null
        : {
            amount: "1000000",
            pay_to: "0x1111111111111111111111111111111111111111",
            network: "eip155:8453",
            asset: "USDC",
          },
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
    ...overrides,
  } as unknown as CheckSellerOutput;
}

test("high1: not_in_catalog must not steer to call_standard_x402 (no §3.3(b) row)", () => {
  const out = evaluateProtectPlan({
    notInCatalog: true,
    recommendation: null,
    registered: true,
    amountUsd: 2,
    planUrl: "https://unknown.example/v1/quote",
  });
  assert.equal(out.protect.available, false);
  assert.notEqual(out.next_action.action_kind, "call_standard_x402");
  assert.equal(out.next_action.action_kind, "abort");
  assert.equal(out.next_action.reason_code, "not_in_catalog");
  assert.equal(out.protect.reason_code, "not_in_catalog");
  assert.notEqual(out.protect.reason_code, "seller_not_registered");
  assert.notEqual(out.protect.reason_code, "score_blocked");
  assert.notEqual(out.protect.reason_code, "eligible");
  assert.notEqual(out.protect.reason_code, "warn_unprotected");
});

test("high2: bridge unavailable steer bridge_unavailable without score_blocked", () => {
  const out = evaluateProtectBridgeUnavailable();
  assert.equal(out.protect.reason_code, "bridge_unavailable");
  assert.equal(out.protect.protect_error_code, null);
  assert.notEqual(out.protect.reason_code, "score_blocked");
  assert.notEqual(out.protect.reason_code, "seller_not_registered");
  assert.notEqual(out.protect.reason_code, "session_uneconomic");
  assert.equal(out.next_action.action_kind, "abort");
  assert.equal(out.next_action.reason_code, "bridge_unavailable");
  assert.equal(out.unavailableReason, "bridge_unavailable");
});

test("high3: unknown amount must not set protect.available true for ALLOW registered", () => {
  const out = evaluateProtectPlan({
    recommendation: "ALLOW",
    registered: true,
    amountUsd: null,
    planUrl: "https://seller.example/v1",
  });
  assert.equal(out.protect.available, false);
  assert.equal(out.protect.mode, null);
  assert.notEqual(out.next_action.action_kind, "call_sdk_protect_pay");
});

test("high3: unknown amount protect.reason_code is amount_unknown not below_single_min (R07)", () => {
  const out = evaluateProtectPlan({
    recommendation: "ALLOW",
    registered: true,
    amountUsd: null,
    planUrl: "https://seller.example/v1",
  });
  assert.equal(out.protect.reason_code, "amount_unknown");
  assert.equal(out.protect.protect_error_code, null);
  assert.equal(out.protect.fee_estimate_basis, "unknown_price");
  assert.notEqual(out.protect.reason_code, "below_single_min");
  assert.notEqual(out.protect.reason_code, "session_uneconomic");
  assert.notEqual(out.protect.reason_code, "score_blocked");
  assert.equal(out.next_action.action_kind, "abort");
  assert.equal(out.next_action.reason_code, "amount_unknown");
  assert.equal(out.unavailableReason, "amount_unknown");
});

test("high3: WARN unregistered with null amount keeps warn_unprotected (not early below_single_min)", () => {
  const out = evaluateProtectPlan({
    recommendation: "WARN",
    registered: false,
    amountUsd: null,
    planUrl: "https://seller.example/v1",
  });
  assert.equal(out.protect.reason_code, "warn_unprotected");
  assert.equal(out.next_action.action_kind, "select_alternative");
});

test("high4: live402AmountUsdForPlan ignores non-matching payTo rows", async () => {
  const url = "https://seller.example/paid";
  const planPayTo = "0x" + "11".repeat(20);
  const usd = await live402AmountUsdForPlan(
    url,
    "GET",
    { pay_to: planPayTo, network: "eip155:8453" },
    {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            x402Version: 2,
            resource: { url },
            accepts: [
              {
                scheme: "exact",
                network: "eip155:8453",
                amount: "250000",
                asset: BASE_USDC,
                payTo: "0x" + "22".repeat(20),
              },
              {
                scheme: "exact",
                network: "eip155:8453",
                amount: "40000000",
                asset: BASE_USDC,
                payTo: "0x" + "33".repeat(20),
              },
            ],
          }),
          { status: 402, headers: { "content-type": "application/json" } },
        ),
      resolve: async () => [{ address: "93.184.216.34", family: 4 as const }],
      dbPresent: false,
      catalogLookup: async () => "absent",
    },
  );
  assert.equal(usd, null);
});

test("medium5: S2 lists find_x402_sellers with protect_supported alongside standard x402", () => {
  const out = evaluateProtectPlan({
    recommendation: "ALLOW",
    registered: false,
    amountUsd: 2,
    planUrl: "https://api.exa.ai/search",
  });
  assert.equal(out.next_action.action_kind, "call_standard_x402");
  assert.equal(out.next_action.mcp_tool, "find_x402_sellers");
  assert.equal(out.next_action.mcp_args?.protect_supported, true);
  assert.equal(out.next_action.mcp_args?.query, "api.exa.ai");
});

test("m3: force_single_order below min with available=false must not call_sdk_protect_pay", () => {
  const out = evaluateProtectPlan({
    recommendation: "ALLOW",
    registered: true,
    amountUsd: 0.2,
    forceSingleOrder: true,
  });
  assert.equal(out.protect.available, false);
  assert.equal(out.protect.reason_code, "below_single_min");
  assert.equal(out.next_action.action_kind, "call_standard_x402");
  assert.equal(out.next_action.sdk_call, null);
  assert.equal(out.next_action.protect_recommended, false);
});

test("m3: force_single_order below min without batch eligibility uses standard x402 only", () => {
  const out = evaluateProtectPlan({
    recommendation: "ALLOW",
    registered: false,
    amountUsd: 0.2,
    forceSingleOrder: true,
  });
  assert.equal(out.next_action.action_kind, "call_standard_x402");
  assert.equal(out.next_action.sdk_call, null);
});

test("m1: SAFE_PAY_PROTECT_REASON_CODES keep spec §3.3(e) matrix eight and SPEC_GAP values", () => {
  assert.deepEqual([...SAFE_PAY_PROTECT_REASON_CODES], [
    "eligible",
    "seller_not_registered",
    "warn_use_escrow",
    "warn_unprotected",
    "score_blocked",
    "session_uneconomic",
    "below_single_min",
    "above_lite_max",
    "bridge_unavailable",
    "amount_unknown",
    "amount_unverified",
    "not_in_catalog",
    "recommendation_unavailable",
    "invalid_amount_usd",
    "live_quote_unavailable",
  ]);
});

const PUBLIC_PROTECT = new Set<string>(SAFE_PAY_PROTECT_REASON_CODES);

test("m1: protect.reason_code for bridge abort is bridge_unavailable", () => {
  const out = evaluateProtectBridgeUnavailable();
  assert.equal(out.protect.reason_code, "bridge_unavailable");
  assert.equal(out.next_action.reason_code, "bridge_unavailable");
  assert.equal(PUBLIC_PROTECT.has(out.protect.reason_code), true);
});

test("m2: catalog listing without verdict is not labeled not_in_catalog", () => {
  const out = evaluateProtectPlan({
    recommendation: null,
    notInCatalog: false,
    registered: true,
    amountUsd: 2,
    planUrl: "https://seller.example/v1",
  });
  assert.equal(out.next_action.action_kind, "abort");
  assert.notEqual(out.next_action.reason_code, "not_in_catalog");
  assert.equal(out.next_action.reason_code, "recommendation_unavailable");
  assert.equal(out.protect.reason_code, "recommendation_unavailable");
  assert.notEqual(out.protect.reason_code, "seller_not_registered");
  assert.notEqual(out.protect.reason_code, "score_blocked");
  assert.notEqual(out.protect.reason_code, "warn_unprotected");
  assert.equal(PUBLIC_PROTECT.has(out.protect.reason_code), true);
});

test("m4: amount_unverified is not retryable for require-mode unavailable (R09, spec 414)", () => {
  const out = evaluateProtectPlan({
    recommendation: "ALLOW",
    registered: true,
    amountUsd: null,
    amountStatus: "unverified",
    planUrl: "https://seller.example/v1",
  });
  assert.equal(out.unavailableReason, "amount_unverified");
  assert.equal(protectUnavailableRetryable("amount_unverified"), false);
  const body = protectUnavailableBody("amount_unverified");
  assert.equal(body.retryable, false);
  assert.equal(body.retry_after_seconds, null);
});

test("low7: S3 warn_use_escrow sdk_call shape matches §3.3.4 schema", () => {
  const out = evaluateProtectPlan({ recommendation: "WARN", registered: true, amountUsd: 2 });
  assert.equal(out.protect.reason_code, "warn_use_escrow");
  assert.deepEqual(Object.keys(out.next_action.sdk_call ?? {}).sort(), ["method", "mode", "package"]);
  assert.equal(out.protect.session_budget_max_usd, "5.000000");
});

test("high1 integration: attachSafePayProtect not_in_catalog does not recommend standard x402", async () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const seller = stubSeller(null);
  const url = "https://unknown.example/v1/quote";
  const plan = safePayPlanOf(url, seller);
  assert.equal(plan.not_in_catalog, true);
  const out = await attachSafePayProtect(url, plan, seller, {
    registry: { ok: true, active: new Map() },
  });
  assert.notEqual(out.next_action.action_kind, "call_standard_x402");
});

const LIVE_PAY = "0x1111111111111111111111111111111111111111";
const LIVE_PUBLIC = [{ address: "93.184.216.34", family: 4 as const }];

function live402Deps(onFetch?: () => void) {
  return {
    fetchImpl: async () => {
      onFetch?.();
      return new Response(
        JSON.stringify({
          x402Version: 2,
          resource: { url: "https://seller.example/v1" },
          accepts: [
            {
              scheme: "exact",
              network: "eip155:8453",
              amount: "1000000",
              asset: BASE_USDC,
              payTo: LIVE_PAY,
            },
          ],
        }),
        { status: 402, headers: { "content-type": "application/json" } },
      );
    },
    resolve: async () => LIVE_PUBLIC,
    dbPresent: false,
    catalogLookup: async () => "absent" as const,
  };
}

test("r_i m1: missing network with one live USDC row is known amount (spec 360)", async () => {
  const resolved = await resolveProtectPlanAmount(
    "https://seller.example/v1",
    "GET",
    { suggested_max_usd: null, pay_to: LIVE_PAY, network: null },
    null,
    live402Deps(),
  );
  assert.equal(resolved.amountStatus, "known");
  assert.equal(resolved.amountUsd, 1);
});

test("r_i m1: registered ALLOW missing network uses live amount and can protect-pay", async () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const seller = stubSeller("ALLOW", {
    canonical_url: "https://seller.example/v1",
    verified_terms: null,
  });
  const url = "https://seller.example/v1";
  const plan = { ...safePayPlanOf(url, seller), suggested_max_usd: null, network: null, pay_to: LIVE_PAY };
  const out = await attachSafePayProtect(url, plan, seller, {
    registry: { ok: true, active: new Map([["seller.example", LIVE_PAY]]) },
    liveDeps: live402Deps(),
  });
  assert.equal(out.protect.available, true);
  assert.equal(out.protect.reason_code, "eligible");
  assert.equal(out.next_action.action_kind, "call_sdk_protect_pay");
});

test("r_i m2: unreadable registry returns bridge_unavailable without calling diagnoseLive", async () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  let fetches = 0;
  const seller = stubSeller("ALLOW", { canonical_url: "https://seller.example/v1", verified_terms: null });
  const url = "https://seller.example/v1";
  const plan = safePayPlanOf(url, seller);
  assert.equal(plan.suggested_max_usd, null);
  const out = await attachSafePayProtect(url, plan, seller, {
    registry: { ok: false, reason: "unavailable" },
    liveDeps: live402Deps(() => {
      fetches += 1;
    }),
  });
  assert.equal(fetches, 0);
  assert.equal(out.protect.reason_code, "bridge_unavailable");
  assert.equal(out.next_action.reason_code, "bridge_unavailable");
  assert.equal(out.next_action.action_kind, "abort");
  assert.equal(out.next_action.sdk_call, null);
});

test("r_i m2: live 402 throw becomes structured live_quote_unavailable", async () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const seller = stubSeller("ALLOW", { canonical_url: "https://seller.example/v1", verified_terms: null });
  const url = "https://seller.example/v1";
  const plan = { ...safePayPlanOf(url, seller), pay_to: LIVE_PAY, suggested_max_usd: null };
  const out = await attachSafePayProtect(url, plan, seller, {
    registry: { ok: true, active: new Map([["seller.example", LIVE_PAY]]) },
    liveDeps: {
      ...live402Deps(),
      catalogLookup: async () => {
        throw new Error("live 402 failed");
      },
    },
  });
  assert.equal(out.protect.available, false);
  assert.equal(out.protect.reason_code, "live_quote_unavailable");
  assert.notEqual(out.protect.reason_code, "bridge_unavailable");
  assert.equal(out.next_action.reason_code, "live_quote_unavailable");
  assert.equal(out.next_action.action_kind, "abort");
  assert.equal(out.next_action.sdk_call, null);
  assert.equal(protectUnavailableBody("live_quote_unavailable").retryable, false);
  assert.equal(protectUnavailableBody("live_quote_unavailable").retry_after_seconds, null);
});

test("r_i low2: unrecognized recommendation is fail-closed not S3 protect pay", () => {
  const out = evaluateProtectPlan({
    recommendation: "UNKNOWN" as "ALLOW",
    registered: true,
    amountUsd: 2,
    sessionEconomicOk: true,
    planUrl: "https://seller.example/v1",
  });
  assert.equal(out.protect.available, false);
  assert.equal(out.protect.reason_code, "recommendation_unavailable");
  assert.equal(out.next_action.reason_code, "recommendation_unavailable");
  assert.equal(out.next_action.action_kind, "abort");
  assert.equal(out.next_action.sdk_call, null);
  assert.notEqual(out.protect.reason_code, "warn_use_escrow");
});