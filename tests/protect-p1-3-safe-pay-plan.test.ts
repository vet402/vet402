// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-p1-3-safe-pay-plan.test.ts
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { jcsSerialize } from "@/lib/signing/jcs";
import { batchFeeFor, formatFeeEstimateUsd, amountBaseFromUsd } from "@/lib/protect/batch-fee";
import {
  E_PROTECT_UNAVAILABLE,
  protectUnavailableBody,
  protectUnavailableRetryable,
} from "@/lib/protect/protect-unavailable";
import {
  REGISTRY_SNAPSHOT_TYPE,
  resetProtectRegistryCacheForTests,
  verifyRegistrySnapshot,
} from "@/lib/protect/registry-snapshot";
import {
  attachSafePayProtect,
  evaluateProtectBridgeUnavailable,
  evaluateProtectPlan,
  registeredFromRegistry,
  resolvePlanAmountUsd,
} from "@/lib/protect/safe-pay-plan-protect";
import { isOriginRegistered } from "@/lib/protect/registry-snapshot";
import { safePayPlanOf, buildSafePayPlan, checkSeller, type McpDeps } from "@/lib/mcp/tools";
import { safePayPlanInputLegacy, safePayPlanOutputLegacy } from "@/lib/mcp/schemas";
import { TOOL_TEXT } from "@/lib/mcp/text";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";
import { parseBody } from "./mcp-route.test";

const saved: Record<string, string | undefined> = {};

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const k of Object.keys(saved)) delete saved[k];
  resetProtectRegistryCacheForTests();
});

function setEnv(key: string, value: string | undefined) {
  if (!(key in saved)) saved[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

test("batchFeeFor matches BP:1063 five reference points", () => {
  assert.equal(batchFeeFor(amountBaseFromUsd(5)), 50_000n);
  assert.equal(formatFeeEstimateUsd(50_000n), "0.050000");
  assert.equal(batchFeeFor(amountBaseFromUsd(1)), 10_000n);
  assert.equal(batchFeeFor(amountBaseFromUsd(0.5)), 10_000n);
  assert.equal(batchFeeFor(amountBaseFromUsd(0.37)), 10_000n);
  assert.equal(batchFeeFor(amountBaseFromUsd(0.05)), 5_000n);
});

test("resolvePlanAmountUsd prefers suggested_max_usd over caller amount_usd", () => {
  assert.equal(resolvePlanAmountUsd({ suggested_max_usd: 2 }, 9), 2);
  assert.equal(resolvePlanAmountUsd({ suggested_max_usd: null }, 1.5), 1.5);
  assert.equal(resolvePlanAmountUsd({ suggested_max_usd: null }, null), null);
});

function stubSeller(recommendation: "ALLOW" | "WARN" | "BLOCK"): CheckSellerOutput {
  return {
    evidence_age: null,
    canonical_url: "https://seller.example/v1",
    method: "GET",
    not_in_catalog: false,
    recommendation,
    reason_codes: [],
    reasons: [],
    refunds: null,
    delivery: null,
    l0_status: "pass",
    verified_terms: {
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
  } as unknown as CheckSellerOutput;
}

const STATES = [
  {
    name: "S1 ALLOW registered economic",
    in: { recommendation: "ALLOW" as const, registered: true, amountUsd: 2 },
    available: true,
    reason: "eligible",
    action: "call_sdk_protect_pay",
    mode: "single-order" as const,
  },
  {
    name: "S2 ALLOW not registered",
    in: { recommendation: "ALLOW" as const, registered: false, amountUsd: 2 },
    available: false,
    reason: "seller_not_registered",
    action: "call_standard_x402",
    mode: null,
  },
  {
    name: "S3 WARN registered",
    in: { recommendation: "WARN" as const, registered: true, amountUsd: 2 },
    available: true,
    reason: "warn_use_escrow",
    action: "call_sdk_protect_pay",
    mode: "single-order" as const,
  },
  {
    name: "S4 WARN not registered",
    in: { recommendation: "WARN" as const, registered: false, amountUsd: 2 },
    available: false,
    reason: "warn_unprotected",
    action: "select_alternative",
    mode: null,
  },
  {
    name: "S5 BLOCK",
    in: { recommendation: "BLOCK" as const, registered: true, amountUsd: 2 },
    available: false,
    reason: "score_blocked",
    action: "abort",
    mode: null,
  },
  {
    name: "S6 above lite max",
    in: { recommendation: "ALLOW" as const, registered: true, amountUsd: 6 },
    available: false,
    reason: "above_lite_max",
    action: "call_standard_x402",
    mode: null,
  },
  {
    name: "S6 below single min forced",
    in: { recommendation: "ALLOW" as const, registered: true, amountUsd: 0.2, forceSingleOrder: true },
    available: false,
    reason: "below_single_min",
    action: "call_standard_x402",
    mode: null,
  },
  {
    name: "S6 session uneconomic",
    in: {
      recommendation: "ALLOW" as const,
      registered: true,
      amountUsd: 2,
      sessionEconomicOk: false,
    },
    available: false,
    reason: "session_uneconomic",
    action: "call_standard_x402",
    mode: null,
  },
  {
    name: "unknown price ALLOW registered",
    in: { recommendation: "ALLOW" as const, registered: true, amountUsd: null, planUrl: "https://seller.example/v1" },
    available: false,
    reason: "amount_unknown",
    action: "abort",
    mode: null,
  },
  {
    name: "unknown price WARN registered",
    in: { recommendation: "WARN" as const, registered: true, amountUsd: null, planUrl: "https://seller.example/v1" },
    available: false,
    reason: "amount_unknown",
    action: "abort",
    mode: null,
  },
] as const;

for (const row of STATES) {
  test(`six-state matrix: ${row.name}`, () => {
    const out = evaluateProtectPlan(row.in);
    assert.equal(out.protect.available, row.available);
    assert.equal(out.protect.reason_code, row.reason);
    assert.equal(out.next_action.action_kind, row.action);
    assert.equal(out.protect.mode, row.mode);
    if (out.next_action.action_kind === "call_sdk_protect_pay") {
      assert.ok(out.next_action.sdk_call, `${row.name} must include sdk_call when recommending protect_pay`);
      assert.equal(out.next_action.protect_recommended, true);
    }
    if (out.protect.available === true) {
      assert.ok(out.protect.mode, `${row.name} must set protect.mode when available`);
    }
  });
}

test("small order uses session-batch mode when registered ALLOW", () => {
  const out = evaluateProtectPlan({ recommendation: "ALLOW", registered: true, amountUsd: 0.37 });
  assert.equal(out.protect.available, true);
  assert.equal(out.protect.mode, "session-batch");
  assert.equal(out.protect.fee_estimate_basis, "session_batch_1usd_target");
});

test("E_PROTECT_UNAVAILABLE retryable flags match spec", () => {
  const retryable = protectUnavailableBody("session_uneconomic");
  assert.equal(retryable.retryable, true);
  assert.equal(retryable.retry_after_seconds, 30);
  assert.equal(protectUnavailableBody("bridge_unavailable").retryable, true);
  assert.equal(protectUnavailableRetryable("amount_unverified"), false);
  assert.equal(protectUnavailableRetryable("amount_unknown"), false);
  assert.equal(protectUnavailableRetryable("recommendation_unavailable"), false);
  assert.equal(protectUnavailableBody("warn_unprotected").retryable, false);
  assert.equal(protectUnavailableBody("seller_not_registered").retry_after_seconds, null);
  assert.equal(protectUnavailableRetryable("unknown_reason"), false);
  assert.equal(protectUnavailableBody("score_blocked").code, E_PROTECT_UNAVAILABLE);
});

test("SAFE_PAY_PLAN_PROTECT_ENABLED off keeps safe_pay_plan JSON identical to safePayPlanOf", async () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", undefined);
  const seller = stubSeller("ALLOW");
  const url = "https://seller.example/v1";
  const legacy = safePayPlanOf(url, seller);
  const built = await buildSafePayPlan(url, seller);
  assert.deepEqual(built, legacy);
  assert.equal("protect" in built, false);
});

test("SAFE_PAY_PLAN_PROTECT_ENABLED off ignores invalid amount_usd like origin/main", async () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", undefined);
  const seller = stubSeller("ALLOW");
  const url = "https://seller.example/v1";
  const legacy = safePayPlanOf(url, seller);
  const built = await buildSafePayPlan(url, seller, { amount_usd: -3 });
  assert.deepEqual(built, legacy);
  assert.equal("protect" in built, false);
  const parsed = safePayPlanInputLegacy.safeParse({ url, method: "GET", amount_usd: -3 });
  assert.equal(parsed.success, true);
});

function checkDeps(): McpDeps {
  return {
    now: () => new Date("2026-12-19T00:00:00.000Z"),
    resolve: (async () => ({ resource: null, endpoints: [] })) as unknown as McpDeps["resolve"],
    decide: (async () => null) as unknown as McpDeps["decide"],
    l1Purchases: async () => [],
    sellerPage: {} as McpDeps["sellerPage"],
    hostExtras: async () => ({}) as never,
  } as unknown as McpDeps;
}

// check_x402_seller has no Protect branch. This pins that the flag does not reach it (not-in-catalog path).
test("SAFE_PAY_PLAN_PROTECT_ENABLED does not change check_x402_seller output", async () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", undefined);
  const off = await checkSeller(checkDeps(), { url: "https://seller.example/v1" });
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const on = await checkSeller(checkDeps(), { url: "https://seller.example/v1" });
  assert.deepEqual(on, off);
  assert.equal("protect" in off, false);
  assert.equal("catalog_pay_to" in off, false);
  assert.equal("catalog_pay_to" in on, false);
});

test("evaluateProtectBridgeUnavailable maps protect to bridge_unavailable", () => {
  const out = evaluateProtectBridgeUnavailable();
  assert.equal(out.protect.reason_code, "bridge_unavailable");
  assert.equal(out.protect.protect_error_code, null);
  assert.notEqual(out.protect.reason_code, "score_blocked");
  assert.notEqual(out.protect.reason_code, "seller_not_registered");
  assert.notEqual(out.protect.reason_code, "session_uneconomic");
  assert.equal(out.next_action.action_kind, "abort");
  assert.equal(out.next_action.reason_code, "bridge_unavailable");
  assert.equal(out.next_action.protect_recommended, false);
  assert.equal(out.unavailableReason, "bridge_unavailable");
});

test("evaluateProtectPlan null recommendation aborts (no §3.3(b) row)", () => {
  const out = evaluateProtectPlan({ recommendation: null, registered: true, amountUsd: 2, notInCatalog: true });
  assert.equal(out.next_action.action_kind, "abort");
  assert.equal(out.protect.available, false);
  assert.equal(out.protect.reason_code, "not_in_catalog");
  assert.equal(out.next_action.reason_code, "not_in_catalog");
  assert.notEqual(out.protect.reason_code, "eligible");
  assert.notEqual(out.protect.reason_code, "warn_use_escrow");
  assert.notEqual(out.protect.reason_code, "warn_unprotected");
  assert.equal(out.unavailableReason, "not_in_catalog");
  assert.equal(out.next_action.reason_code, "not_in_catalog");
});

test("registeredFromRegistry treats unconfigured as bridgeUnavailable", () => {
  const r = registeredFromRegistry({ ok: false, reason: "unconfigured" }, "seller.example", "0x1111111111111111111111111111111111111111");
  assert.equal(r.bridgeUnavailable, true);
  assert.equal(r.registered, false);
});

test("isOriginRegistered matches registry origins stored as https URLs", () => {
  const active = new Map([["https://api.exa.ai", "0x1111111111111111111111111111111111111111"]]);
  assert.equal(isOriginRegistered(active, "api.exa.ai", "0x1111111111111111111111111111111111111111"), true);
});

test("attachSafePayProtect returns bridge_unavailable when registry cannot load", async () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const seller = stubSeller("ALLOW");
  const url = "https://seller.example/v1";
  const plan = safePayPlanOf(url, seller);
  const out = await attachSafePayProtect(url, plan, seller, {
    registry: { ok: false, reason: "unavailable" },
  });
  assert.equal(out.protect?.reason_code, "bridge_unavailable");
  assert.equal(out.next_action?.reason_code, "bridge_unavailable");
  assert.equal(out.next_action?.action_kind, "abort");
  assert.equal(out.next_action?.reason_code, "bridge_unavailable");
});

test("SAFE_PAY_PLAN_PROTECT_ENABLED off keeps safe_pay_plan tools/list metadata identical to origin/main", async () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", undefined);
  delete process.env.DATABASE_URL;
  const V2025 = { "mcp-protocol-version": "2025-06-18" };
  const init = {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test-client", version: "1.0.0" } },
  };
  const { POST } = await import("@/app/api/mcp/route");
  const { NextRequest } = await import("next/server");
  let ipSeq = 0;
  const post = async (body: unknown, extraHeaders: Record<string, string> = {}) => {
    const req = new NextRequest("http://localhost:3000/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "x-real-ip": `198.51.100.${++ipSeq % 250}`,
        ...extraHeaders,
      },
      body: JSON.stringify(body),
    });
    const res = await POST(req);
    const text = await res.text();
    return parseBody(res.headers.get("content-type") ?? "", text);
  };
  await post(init, V2025);
  const listed = await post({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }, V2025);
  const tool = (listed.result as {
    tools: {
      name: string;
      title?: string;
      description?: string;
      inputSchema?: { properties?: Record<string, unknown> };
      outputSchema?: { properties?: Record<string, unknown> };
    }[];
  }).tools.find((t) => t.name === "safe_pay_plan");
  assert.ok(tool);
  const originMainFace = {
    title: TOOL_TEXT.safe_pay_plan.title,
    description: TOOL_TEXT.safe_pay_plan.description,
    inputKeys: Object.keys(safePayPlanInputLegacy.shape).sort(),
    outputKeys: Object.keys(safePayPlanOutputLegacy.shape).sort(),
  };
  assert.deepEqual(
    {
      title: tool.title,
      description: tool.description,
      inputKeys: Object.keys(tool.inputSchema?.properties ?? {}).sort(),
      outputKeys: Object.keys(tool.outputSchema?.properties ?? {}).sort(),
    },
    originMainFace,
  );
  assert.equal("amount_usd" in (tool.inputSchema?.properties ?? {}), false);
  const outProps = Object.keys(tool.outputSchema?.properties ?? {});
  assert.deepEqual(outProps.sort(), Object.keys(safePayPlanOutputLegacy.shape).sort());
  assert.equal(outProps.includes("protect"), false);
  assert.equal(outProps.includes("next_action"), false);
});

test("registry snapshot verifies Ed25519 signature and matches deliveryKey", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const asOf = Math.floor(Date.now() / 1000);
  const body = {
    type: REGISTRY_SNAPSHOT_TYPE,
    asOf,
    items: [{ origin: "seller.example", deliveryKey: "0x1111111111111111111111111111111111111111", declarations: [] }],
  };
  const sig = edSign(null, Buffer.from(jcsSerialize(body), "utf8"), privateKey).toString("hex");
  const snap = { ...body, signature: `0x${sig}` };
  const der = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  const rawHex = `0x${der.subarray(der.length - 32).toString("hex")}`;
  setEnv("PROTECT_REGISTRY_SNAPSHOT_PUBLIC_KEY", rawHex);
  const active = verifyRegistrySnapshot(snap, publicKey, asOf);
  assert.ok(active);
  assert.equal(active!.get("seller.example"), "0x1111111111111111111111111111111111111111");
});