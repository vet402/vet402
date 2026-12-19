// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-p1-3-eval-order.test.ts
// Decision-table evaluation order: later-stage I/O must not run. Literals only.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { BASE_USDC } from "@/lib/observatory/x402-payer";
import {
  attachSafePayProtect,
  evaluateProtectPlan,
  resolveProtectPlanAmount,
} from "@/lib/protect/safe-pay-plan-protect";
import { safePayPlanOf } from "@/lib/mcp/tools";
import { SAFE_PAY_PROTECT_REASON_CODES, safePayProtectBlockSchema } from "@/lib/mcp/schemas";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";
import { protectUnavailableBody } from "@/lib/protect/protect-unavailable";
import type { RegistryLoadResult } from "@/lib/protect/registry-snapshot";

const PAY = "0x1111111111111111111111111111111111111111";
const PUBLIC = [{ address: "93.184.216.34", family: 4 as const }];
const PUBLIC_PROTECT = new Set<string>(SAFE_PAY_PROTECT_REASON_CODES);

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
    ...overrides,
  } as unknown as CheckSellerOutput;
}

function accept(amount: string, payTo = PAY) {
  return {
    scheme: "exact",
    network: "eip155:8453",
    amount,
    asset: BASE_USDC,
    payTo,
  };
}

function spies() {
  const counts = { fetches: 0, registryReads: 0 };
  const registry: RegistryLoadResult = {
    ok: true,
    active: new Map([["seller.example", PAY]]),
  };
  const watchedRegistry = new Proxy(registry, {
    get(target, prop, receiver) {
      counts.registryReads += 1;
      return Reflect.get(target, prop, receiver);
    },
  });
  const liveDeps = {
    fetchImpl: async () => {
      counts.fetches += 1;
      return new Response(
        JSON.stringify({
          x402Version: 2,
          resource: { url: "https://seller.example/v1" },
          accepts: [accept("1000000")],
        }),
        { status: 402, headers: { "content-type": "application/json" } },
      );
    },
    resolve: async () => PUBLIC,
    dbPresent: false,
    catalogLookup: async () => "absent" as const,
  };
  return { counts, registry: watchedRegistry, liveDeps };
}

function throwingLiveDeps(counts: { fetches: number }) {
  return {
    fetchImpl: async () => {
      counts.fetches += 1;
      throw new Error("live 402 failed");
    },
    resolve: async () => PUBLIC,
    dbPresent: false,
    catalogLookup: async () => {
      throw new Error("live 402 failed");
    },
  };
}

test("step1 BLOCK decides before ledger read and live 402 fetch", async () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const { counts, registry, liveDeps } = spies();
  const seller = stubSeller("BLOCK");
  const url = "https://seller.example/v1";
  const plan = { ...safePayPlanOf(url, seller), suggested_max_usd: null, pay_to: PAY, network: "eip155:8453" };
  const out = await attachSafePayProtect(url, plan, seller, { registry, liveDeps });
  assert.equal(counts.registryReads, 0);
  assert.equal(counts.fetches, 0);
  assert.equal(out.protect.reason_code, "score_blocked");
  assert.equal(out.protect.protect_error_code, "E_SCORE_BLOCK");
  assert.equal(out.next_action.action_kind, "abort");
  assert.equal(out.next_action.sdk_call, null);
});

test("step1 BLOCK + diagnoseLive throw stays score_blocked E_SCORE_BLOCK", async () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const counts = { fetches: 0, registryReads: 0 };
  const seller = stubSeller("BLOCK");
  const url = "https://seller.example/v1";
  const plan = { ...safePayPlanOf(url, seller), suggested_max_usd: null, pay_to: PAY, network: "eip155:8453" };
  const registry: RegistryLoadResult = { ok: true, active: new Map([["seller.example", PAY]]) };
  const out = await attachSafePayProtect(url, plan, seller, {
    registry,
    liveDeps: throwingLiveDeps(counts),
  });
  assert.equal(counts.fetches, 0);
  assert.equal(out.protect.available, false);
  assert.equal(out.protect.reason_code, "score_blocked");
  assert.equal(out.protect.protect_error_code, "E_SCORE_BLOCK");
  assert.equal(out.next_action.action_kind, "abort");
  assert.equal(out.next_action.reason_code, "score_blocked");
  assert.equal(protectUnavailableBody("score_blocked").retryable, false);
});

test("step2 catalog-out decides before ledger read and live 402 fetch", async () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const { counts, registry, liveDeps } = spies();
  const seller = stubSeller(null);
  const url = "https://unknown.example/v1/quote";
  const plan = { ...safePayPlanOf(url, seller), suggested_max_usd: null };
  assert.equal(plan.not_in_catalog, true);
  const out = await attachSafePayProtect(url, plan, seller, { registry, liveDeps });
  assert.equal(counts.registryReads, 0);
  assert.equal(counts.fetches, 0);
  assert.equal(out.protect.available, false);
  assert.equal(out.next_action.action_kind, "abort");
  assert.equal(out.next_action.sdk_call, null);
  assert.equal(PUBLIC_PROTECT.has(out.protect.reason_code), true);
  assert.equal(out.protect.reason_code, "not_in_catalog");
});

test("step3 in-catalog recommendation null decides before ledger read and live 402 fetch", async () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const { counts, registry, liveDeps } = spies();
  const seller = stubSeller(null, { not_in_catalog: false, canonical_url: "https://seller.example/v1" });
  const url = "https://seller.example/v1";
  const plan = {
    ...safePayPlanOf(url, seller),
    not_in_catalog: false,
    recommendation: null,
    suggested_max_usd: null,
    pay_to: PAY,
    network: "eip155:8453",
  };
  const out = await attachSafePayProtect(url, plan, seller, { registry, liveDeps });
  assert.equal(counts.registryReads, 0);
  assert.equal(counts.fetches, 0);
  assert.equal(out.next_action.action_kind, "abort");
  assert.equal(PUBLIC_PROTECT.has(out.protect.reason_code), true);
  assert.equal(out.protect.reason_code, "recommendation_unavailable");
});

test("step4 unrecognized recommendation decides before ledger read and live 402 fetch", async () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const { counts, registry, liveDeps } = spies();
  const seller = stubSeller("ALLOW");
  const url = "https://seller.example/v1";
  const plan = {
    ...safePayPlanOf(url, seller),
    recommendation: "UNKNOWN" as "ALLOW",
    not_in_catalog: false,
    suggested_max_usd: null,
    pay_to: PAY,
    network: "eip155:8453",
  };
  const out = await attachSafePayProtect(url, plan, seller, { registry, liveDeps });
  assert.equal(counts.registryReads, 0);
  assert.equal(counts.fetches, 0);
  assert.equal(out.next_action.action_kind, "abort");
  assert.notEqual(out.next_action.action_kind, "call_sdk_protect_pay");
  assert.equal(PUBLIC_PROTECT.has(out.protect.reason_code), true);
  assert.equal(out.protect.reason_code, "recommendation_unavailable");
});

test("step5 unreadable registry does not call diagnoseLive", async () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const { counts, liveDeps } = spies();
  const seller = stubSeller("ALLOW");
  const url = "https://seller.example/v1";
  const plan = { ...safePayPlanOf(url, seller), suggested_max_usd: null, pay_to: PAY, network: "eip155:8453" };
  const out = await attachSafePayProtect(url, plan, seller, {
    registry: { ok: false, reason: "unavailable" },
    liveDeps,
  });
  assert.equal(counts.fetches, 0);
  assert.equal(out.next_action.action_kind, "abort");
  assert.equal(out.next_action.reason_code, "bridge_unavailable");
  assert.equal(out.protect.reason_code, "bridge_unavailable");
  assert.equal(PUBLIC_PROTECT.has(out.protect.reason_code), true);
  assert.notEqual(out.protect.reason_code, "seller_not_registered");
});

test("step6 unregistered ALLOW does not call diagnoseLive", async () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const { counts, liveDeps } = spies();
  const seller = stubSeller("ALLOW");
  const url = "https://seller.example/v1";
  const plan = { ...safePayPlanOf(url, seller), suggested_max_usd: null, pay_to: PAY, network: "eip155:8453" };
  const out = await attachSafePayProtect(url, plan, seller, {
    registry: { ok: true, active: new Map() },
    liveDeps,
  });
  assert.equal(counts.fetches, 0);
  assert.equal(out.protect.reason_code, "seller_not_registered");
  assert.equal(out.next_action.action_kind, "call_standard_x402");
});

test("step7 unregistered WARN does not call diagnoseLive", async () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const { counts, liveDeps } = spies();
  const seller = stubSeller("WARN");
  const url = "https://seller.example/v1";
  const plan = { ...safePayPlanOf(url, seller), suggested_max_usd: null, pay_to: PAY, network: "eip155:8453" };
  const out = await attachSafePayProtect(url, plan, seller, {
    registry: { ok: true, active: new Map() },
    liveDeps,
  });
  assert.equal(counts.fetches, 0);
  assert.equal(out.protect.reason_code, "warn_unprotected");
  assert.equal(out.next_action.action_kind, "select_alternative");
});

test("known amount 0 is invalid and emits no payment instruction", () => {
  const out = evaluateProtectPlan({
    recommendation: "ALLOW",
    registered: true,
    amountUsd: 0,
    amountStatus: "known",
    sessionEconomicOk: true,
    planUrl: "https://seller.example/v1",
  });
  assert.equal(out.protect.available, false);
  assert.notEqual(out.next_action.action_kind, "call_sdk_protect_pay");
  assert.notEqual(out.next_action.action_kind, "call_standard_x402");
  assert.equal(out.next_action.sdk_call, null);
  assert.equal(out.next_action.action_kind, "abort");
  assert.equal(out.protect.reason_code, "invalid_amount_usd");
  assert.notEqual(out.protect.reason_code, "below_single_min");
});

test("known negative and non-finite amounts emit no payment instruction", () => {
  for (const amountUsd of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const out = evaluateProtectPlan({
      recommendation: "ALLOW",
      registered: true,
      amountUsd,
      amountStatus: "known",
      sessionEconomicOk: true,
    });
    assert.equal(out.protect.available, false, String(amountUsd));
    assert.equal(out.next_action.action_kind, "abort", String(amountUsd));
    assert.equal(out.next_action.sdk_call, null, String(amountUsd));
    assert.equal(out.protect.reason_code, "invalid_amount_usd", String(amountUsd));
    assert.notEqual(out.protect.reason_code, "below_single_min", String(amountUsd));
  }
});

test("live 402 matching amount 0 is invalid and does not protect-pay", async () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const seller = stubSeller("ALLOW");
  const url = "https://seller.example/v1";
  const plan = { ...safePayPlanOf(url, seller), suggested_max_usd: null, pay_to: PAY, network: "eip155:8453" };
  const out = await attachSafePayProtect(url, plan, seller, {
    registry: { ok: true, active: new Map([["seller.example", PAY]]) },
    liveDeps: {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            x402Version: 2,
            resource: { url },
            accepts: [accept("0")],
          }),
          { status: 402, headers: { "content-type": "application/json" } },
        ),
      resolve: async () => PUBLIC,
      dbPresent: false,
      catalogLookup: async () => "absent",
    },
  });
  assert.equal(out.protect.available, false);
  assert.equal(out.next_action.action_kind, "abort");
  assert.equal(out.next_action.sdk_call, null);
  assert.equal(out.protect.reason_code, "invalid_amount_usd");
  assert.notEqual(out.protect.reason_code, "below_single_min");
});

test("same payTo and network with two USDC amounts is unverified", async () => {
  const resolved = await resolveProtectPlanAmount(
    "https://seller.example/v1",
    "GET",
    { suggested_max_usd: null, pay_to: PAY, network: "eip155:8453" },
    null,
    {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            x402Version: 2,
            resource: { url: "https://seller.example/v1" },
            accepts: [accept("1000000"), accept("80000000")],
          }),
          { status: 402, headers: { "content-type": "application/json" } },
        ),
      resolve: async () => PUBLIC,
      dbPresent: false,
      catalogLookup: async () => "absent",
    },
  );
  assert.equal(resolved.amountStatus, "unverified");
  assert.equal(resolved.amountUsd, null);
});

test("registered ALLOW with two matching live amounts does not protect-pay", async () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const seller = stubSeller("ALLOW");
  const url = "https://seller.example/v1";
  const plan = { ...safePayPlanOf(url, seller), suggested_max_usd: null, pay_to: PAY, network: "eip155:8453" };
  const out = await attachSafePayProtect(url, plan, seller, {
    registry: { ok: true, active: new Map([["seller.example", PAY]]) },
    liveDeps: {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            x402Version: 2,
            resource: { url },
            accepts: [accept("1000000"), accept("80000000")],
          }),
          { status: 402, headers: { "content-type": "application/json" } },
        ),
      resolve: async () => PUBLIC,
      dbPresent: false,
      catalogLookup: async () => "absent",
    },
  });
  assert.equal(out.protect.available, false);
  assert.notEqual(out.next_action.action_kind, "call_sdk_protect_pay");
  assert.equal(out.next_action.sdk_call, null);
  assert.equal(out.next_action.action_kind, "abort");
});

test("protect.reason_code stays on the public contract list on gap rows", () => {
  const rows = [
    evaluateProtectPlan({ recommendation: "ALLOW", registered: true, amountUsd: 2, notInCatalog: true }),
    evaluateProtectPlan({ recommendation: null, registered: true, amountUsd: 2, notInCatalog: false }),
    evaluateProtectPlan({
      recommendation: "ALLOW",
      registered: false,
      registryUnreadable: true,
      amountUsd: 2,
    }),
    evaluateProtectPlan({ recommendation: "ALLOW", registered: true, amountUsd: null }),
    evaluateProtectPlan({
      recommendation: "WARN",
      registered: true,
      amountUsd: null,
      amountStatus: "unverified",
    }),
    evaluateProtectPlan({
      recommendation: "ALLOW",
      registered: true,
      amountUsd: 0,
      amountStatus: "known",
    }),
    evaluateProtectPlan({
      recommendation: "ALLOW",
      registered: true,
      amountUsd: null,
      amountStatus: "unknown",
      liveQuoteUnavailable: true,
    }),
  ];
  const expected = [
    "not_in_catalog",
    "recommendation_unavailable",
    "bridge_unavailable",
    "amount_unknown",
    "amount_unverified",
    "invalid_amount_usd",
    "live_quote_unavailable",
  ];
  for (let i = 0; i < rows.length; i++) {
    const out = rows[i]!;
    assert.equal(out.protect.reason_code, expected[i], expected[i]);
    assert.equal(out.protect.reason_code, out.next_action.reason_code, expected[i]);
    assert.equal(PUBLIC_PROTECT.has(out.protect.reason_code), true, out.protect.reason_code);
    assert.equal(safePayProtectBlockSchema.shape.reason_code.safeParse(out.protect.reason_code).success, true);
    assert.equal(out.protect.available, false);
    assert.equal(out.next_action.sdk_call, null);
  }
});
