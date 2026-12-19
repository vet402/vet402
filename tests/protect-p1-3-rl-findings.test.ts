// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-p1-3-rl-findings.test.ts
// r_l 中1: live 402 fetch throw is not bridge_unavailable. Registry unread stays bridge_unavailable.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { BASE_USDC } from "@/lib/observatory/x402-payer";
import { attachSafePayProtect, evaluateProtectPlan } from "@/lib/protect/safe-pay-plan-protect";
import { safePayPlanOf } from "@/lib/mcp/tools";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";
import { protectUnavailableBody, protectUnavailableRetryable } from "@/lib/protect/protect-unavailable";

const LIVE_PAY = "0x1111111111111111111111111111111111111111";
const LIVE_PUBLIC = [{ address: "93.184.216.34", family: 4 as const }];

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
    canonical_url: "https://seller.example/v1",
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
            pay_to: LIVE_PAY,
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

function throwingLiveDeps() {
  return {
    fetchImpl: async () => {
      throw new Error("live 402 failed");
    },
    resolve: async () => LIVE_PUBLIC,
    dbPresent: false,
    catalogLookup: async () => {
      throw new Error("live 402 failed");
    },
  };
}

function okLiveDeps() {
  return {
    fetchImpl: async () =>
      new Response(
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
      ),
    resolve: async () => LIVE_PUBLIC,
    dbPresent: false,
    catalogLookup: async () => "absent" as const,
  };
}

test("r_l m1: registry readable and diagnoseLive throw is live_quote_unavailable not bridge_unavailable", async () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const seller = stubSeller("ALLOW", { verified_terms: null });
  const url = "https://seller.example/v1";
  const plan = { ...safePayPlanOf(url, seller), pay_to: LIVE_PAY, suggested_max_usd: null };
  const out = await attachSafePayProtect(url, plan, seller, {
    registry: { ok: true, active: new Map([["seller.example", LIVE_PAY]]) },
    liveDeps: throwingLiveDeps(),
  });
  assert.equal(out.protect.available, false);
  assert.equal(out.protect.reason_code, "live_quote_unavailable");
  assert.notEqual(out.protect.reason_code, "bridge_unavailable");
  assert.equal(out.next_action.reason_code, "live_quote_unavailable");
  assert.equal(out.next_action.action_kind, "abort");
  assert.equal(out.next_action.sdk_call, null);
  assert.notEqual(out.next_action.action_kind, "call_sdk_protect_pay");
  assert.notEqual(out.next_action.action_kind, "call_standard_x402");
  assert.equal(out.protect.fee_estimate_basis, "unknown_price");
  assert.equal(protectUnavailableRetryable("live_quote_unavailable"), false);
  assert.equal(protectUnavailableBody("live_quote_unavailable").retryable, false);
  assert.equal(protectUnavailableBody("live_quote_unavailable").retry_after_seconds, null);
});

test("r_l m1: WARN registered live 402 throw is live_quote_unavailable", async () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const seller = stubSeller("WARN", { verified_terms: null });
  const url = "https://seller.example/v1";
  const plan = { ...safePayPlanOf(url, seller), pay_to: LIVE_PAY, suggested_max_usd: null };
  const out = await attachSafePayProtect(url, plan, seller, {
    registry: { ok: true, active: new Map([["seller.example", LIVE_PAY]]) },
    liveDeps: throwingLiveDeps(),
  });
  assert.equal(out.protect.reason_code, "live_quote_unavailable");
  assert.notEqual(out.protect.reason_code, "bridge_unavailable");
  assert.equal(out.next_action.action_kind, "abort");
  assert.equal(out.next_action.sdk_call, null);
});

test("r_l m1: unreadable registry stays bridge_unavailable and does not fetch live 402", async () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  let fetches = 0;
  const seller = stubSeller("ALLOW", { verified_terms: null });
  const url = "https://seller.example/v1";
  const plan = { ...safePayPlanOf(url, seller), suggested_max_usd: null, pay_to: LIVE_PAY };
  const out = await attachSafePayProtect(url, plan, seller, {
    registry: { ok: false, reason: "unavailable" },
    liveDeps: {
      ...okLiveDeps(),
      fetchImpl: async () => {
        fetches += 1;
        throw new Error("should not fetch");
      },
    },
  });
  assert.equal(fetches, 0);
  assert.equal(out.protect.reason_code, "bridge_unavailable");
  assert.equal(out.next_action.reason_code, "bridge_unavailable");
  assert.equal(out.next_action.action_kind, "abort");
  assert.equal(out.next_action.sdk_call, null);
  assert.equal(protectUnavailableBody("bridge_unavailable").retryable, true);
});

test("r_l m1: evaluateProtectPlan liveQuoteUnavailable is live_quote_unavailable after registration", () => {
  const out = evaluateProtectPlan({
    recommendation: "ALLOW",
    registered: true,
    amountUsd: null,
    amountStatus: "unknown",
    liveQuoteUnavailable: true,
    planUrl: "https://seller.example/v1",
  });
  assert.equal(out.protect.reason_code, "live_quote_unavailable");
  assert.notEqual(out.protect.reason_code, "bridge_unavailable");
  assert.notEqual(out.protect.reason_code, "amount_unknown");
  assert.equal(out.next_action.action_kind, "abort");
  assert.equal(out.next_action.sdk_call, null);
  assert.equal(out.unavailableReason, "live_quote_unavailable");
});

test("r_l m1: BLOCK still wins over liveQuoteUnavailable", () => {
  const out = evaluateProtectPlan({
    recommendation: "BLOCK",
    registered: true,
    amountUsd: null,
    liveQuoteUnavailable: true,
    planUrl: "https://seller.example/v1",
  });
  assert.equal(out.protect.reason_code, "score_blocked");
  assert.equal(out.protect.protect_error_code, "E_SCORE_BLOCK");
});
