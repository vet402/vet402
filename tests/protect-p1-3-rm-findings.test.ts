// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-p1-3-rm-findings.test.ts
// Reproductions from p13fix_r_m.out. Expected values follow the decision table, not the current implementation.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { BASE_USDC } from "@/lib/observatory/x402-payer";
import {
  attachSafePayProtect,
  evaluateProtectPlan,
  inspectPlanAmountUsd,
  resolveProtectPlanAmount,
} from "@/lib/protect/safe-pay-plan-protect";
import { safePayPlanOf } from "@/lib/mcp/tools";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";
import { protectUnavailableBody, protectUnavailableRetryable } from "@/lib/protect/protect-unavailable";

const PAY = "0x1111111111111111111111111111111111111111";
const PUBLIC = [{ address: "93.184.216.34", family: 4 as const }];
const URL = "https://seller.example/v1";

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

function accept(amount: string, payTo = PAY, network = "eip155:8453", asset = BASE_USDC) {
  return { scheme: "exact", network, amount, asset, payTo };
}

function stubSeller(): CheckSellerOutput {
  return {
    evidence_age: null,
    canonical_url: URL,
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
          resource: { url: URL },
          accepts,
        }),
        { status: 402, headers: { "content-type": "application/json" } },
      ),
    resolve: async () => PUBLIC,
    dbPresent: false,
    catalogLookup: async () => "absent" as const,
  };
}

test("r_m high1: 1 USDC plus a 0 amount row on the same payTo and network proceeds to protect_pay", async () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const resolved = await resolveProtectPlanAmount(
    URL,
    "GET",
    { suggested_max_usd: null, pay_to: PAY, network: "eip155:8453" },
    null,
    liveDeps([accept("1000000"), accept("0")]),
  );
  assert.equal(resolved.amountStatus, "known");
  assert.equal(resolved.amountUsd, 1);

  const seller = stubSeller();
  const plan = { ...safePayPlanOf(URL, seller), suggested_max_usd: null, pay_to: PAY, network: "eip155:8453" };
  const out = await attachSafePayProtect(URL, plan, seller, {
    registry: { ok: true, active: new Map([["seller.example", PAY]]) },
    liveDeps: liveDeps([accept("1000000"), accept("0")]),
  });
  assert.equal(out.protect.available, true);
  assert.equal(out.protect.reason_code, "eligible");
  assert.equal(out.next_action.action_kind, "call_sdk_protect_pay");
  assert.deepEqual(out.next_action.sdk_call, {
    package: "@vet402/sdk",
    method: "protect_pay",
    mode: "single-order",
  });
});

test("r_m high1: two different positive amounts on the same payTo and network stay unverified", async () => {
  const resolved = await resolveProtectPlanAmount(
    URL,
    "GET",
    { suggested_max_usd: null, pay_to: PAY, network: "eip155:8453" },
    null,
    liveDeps([accept("1000000"), accept("2000000")]),
  );
  assert.equal(resolved.amountStatus, "unverified");
  assert.equal(resolved.amountUsd, null);

  const out = evaluateProtectPlan({
    recommendation: "ALLOW",
    registered: true,
    amountUsd: resolved.amountUsd,
    amountStatus: resolved.amountStatus,
    sessionEconomicOk: true,
    planUrl: URL,
  });
  assert.equal(out.protect.available, false);
  assert.equal(out.protect.reason_code, "amount_unverified");
  assert.equal(out.next_action.action_kind, "abort");
  assert.equal(out.next_action.sdk_call, null);
});

test("r_m high1: a lone 0 amount live row stays invalid_amount_usd", async () => {
  const resolved = await resolveProtectPlanAmount(
    URL,
    "GET",
    { suggested_max_usd: null, pay_to: PAY, network: "eip155:8453" },
    null,
    liveDeps([accept("0")]),
  );
  assert.equal(resolved.amountStatus, "invalid");
  assert.equal(resolved.amountUsd, 0);
});

test("r_m mid1: live_quote_unavailable is not retryable (spec 3.3(d))", async () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const seller = stubSeller();
  const plan = { ...safePayPlanOf(URL, seller), suggested_max_usd: null, pay_to: PAY, network: "eip155:8453" };
  const out = await attachSafePayProtect(URL, plan, seller, {
    registry: { ok: true, active: new Map([["seller.example", PAY]]) },
    liveDeps: {
      fetchImpl: async () => {
        throw new Error("live 402 failed");
      },
      resolve: async () => PUBLIC,
      dbPresent: false,
      catalogLookup: async () => {
        throw new Error("live 402 failed");
      },
    },
  });
  assert.equal(out.protect.reason_code, "live_quote_unavailable");
  assert.equal(out.next_action.action_kind, "abort");
  assert.equal(out.next_action.sdk_call, null);
  assert.equal(protectUnavailableRetryable("live_quote_unavailable"), false);
  const body = protectUnavailableBody("live_quote_unavailable");
  assert.equal(body.retryable, false);
  assert.equal(body.retry_after_seconds, null);
});

test("r_m mid2: live 402 body over 256 KiB is unread and does not protect-pay", async () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const cap = 256 * 1024;
  const chunkSize = 16 * 1024;
  const totalBytes = 512 * 1024;
  let pulled = 0;
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (pulled >= totalBytes) {
          controller.close();
          return;
        }
        const next = new Uint8Array(Math.min(chunkSize, totalBytes - pulled));
        next.fill(0x78);
        pulled += next.byteLength;
        controller.enqueue(next);
      },
    },
    { highWaterMark: 0 },
  );

  const resolved = await resolveProtectPlanAmount(
    URL,
    "GET",
    { suggested_max_usd: null, pay_to: PAY, network: "eip155:8453" },
    null,
    {
      fetchImpl: async () => new Response(body, { status: 402, headers: { "content-type": "application/json" } }),
      resolve: async () => PUBLIC,
      dbPresent: false,
      catalogLookup: async () => "absent" as const,
    },
  );
  assert.equal(resolved.amountStatus, "unknown");
  assert.equal(resolved.amountUsd, null);
  assert.ok(pulled <= cap + chunkSize, `pulled ${pulled} bytes past the 256 KiB cap`);
  assert.ok(pulled < totalBytes, `pulled the whole ${totalBytes} byte body`);

  pulled = 0;
  const body2 = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (pulled >= totalBytes) {
          controller.close();
          return;
        }
        const next = new Uint8Array(Math.min(chunkSize, totalBytes - pulled));
        next.fill(0x78);
        pulled += next.byteLength;
        controller.enqueue(next);
      },
    },
    { highWaterMark: 0 },
  );
  const seller = stubSeller();
  const plan = { ...safePayPlanOf(URL, seller), suggested_max_usd: null, pay_to: PAY, network: "eip155:8453" };
  const out = await attachSafePayProtect(URL, plan, seller, {
    registry: { ok: true, active: new Map([["seller.example", PAY]]) },
    liveDeps: {
      fetchImpl: async () => new Response(body2, { status: 402, headers: { "content-type": "application/json" } }),
      resolve: async () => PUBLIC,
      dbPresent: false,
      catalogLookup: async () => "absent" as const,
    },
  });
  assert.equal(out.protect.available, false);
  assert.equal(out.next_action.action_kind, "abort");
  assert.equal(out.next_action.sdk_call, null);
  assert.notEqual(out.next_action.action_kind, "call_sdk_protect_pay");
  assert.ok(pulled < totalBytes, `attach pulled the whole ${totalBytes} byte body`);
});

test("r_m mid3: caller amount over 1e9 is invalid_amount_usd not above_lite_max", () => {
  assert.deepEqual(inspectPlanAmountUsd({ suggested_max_usd: null }, 1_000_000_001), { status: "invalid" });
  const out = evaluateProtectPlan({
    recommendation: "ALLOW",
    registered: true,
    amountUsd: 1_000_000_001,
    sessionEconomicOk: true,
    planUrl: URL,
  });
  assert.equal(out.protect.available, false);
  assert.equal(out.protect.reason_code, "invalid_amount_usd");
  assert.notEqual(out.protect.reason_code, "above_lite_max");
  assert.equal(out.next_action.action_kind, "abort");
  assert.notEqual(out.next_action.action_kind, "call_standard_x402");
  assert.equal(out.next_action.sdk_call, null);
  assert.equal(out.next_action.reason_code, "invalid_amount_usd");
});

test("r_m mid3: caller amount of exactly 1e9 stays a known amount", () => {
  assert.deepEqual(inspectPlanAmountUsd({ suggested_max_usd: null }, 1_000_000_000), {
    status: "known",
    amountUsd: 1_000_000_000,
  });
});

test("r_m low1: BLOCK with amount 0 keeps unknown_price because 0 is not a known amount", () => {
  const out = evaluateProtectPlan({
    recommendation: "BLOCK",
    registered: true,
    amountUsd: 0,
    amountStatus: "known",
  });
  assert.equal(out.protect.reason_code, "score_blocked");
  assert.equal(out.protect.fee_estimate_basis, "unknown_price");
  assert.equal(out.protect.fee_estimate_usd, null);
  assert.equal(out.next_action.action_kind, "abort");
  assert.equal(out.next_action.sdk_call, null);
});

test("r_m low2: bidi hostname is not copied into find_x402_sellers query", () => {
  const out = evaluateProtectPlan({
    recommendation: "ALLOW",
    registered: false,
    amountUsd: 2,
    planUrl: "https://seller\u202Eexample.com/v1",
  });
  assert.equal(out.protect.reason_code, "seller_not_registered");
  assert.equal(out.next_action.mcp_tool, "find_x402_sellers");
  assert.deepEqual(out.next_action.mcp_args, { protect_supported: true });
  assert.equal(Object.hasOwn(out.next_action.mcp_args ?? {}, "query"), false);
});
