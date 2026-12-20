// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/trust-layer-p1-4-registry-throw.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { buildDecision, type DecisionResult, type DecisionSubject } from "@/lib/decision/decide";
import type { SellerFacts } from "@/lib/decision/types";
import { checkSeller, registerVet402Tools } from "@/lib/mcp/tools";
import type { CheckSellerDeps } from "@/lib/mcp/check-seller-deps";
import type { McpDeps } from "@/lib/mcp/tools";
import { PROTECT_P14_DECISION_TABLE } from "./fixtures/protect-p1-4-decision-table";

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

function flagsBothOn() {
  setEnv("VET402_PROTECT_PAY_FUNNEL_ENABLED", "true");
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  setEnv("PROTECT_RANKING_BLEND_ENABLED", undefined);
}

const PAY_TO = "0x1111111111111111111111111111111111111111";
const NOW = new Date("2026-12-18T00:00:00Z");
const subject: DecisionSubject = {
  type: "resource",
  id: "r".repeat(64),
  endpoint_id: "e".repeat(64),
  observatory_id: "00000000-0000-0000-0000-000000000001",
  canonical_url: "https://api.example.org/x",
  method: "GET",
};
const facts: SellerFacts = {
  l0: { status: "pass", observed_at: "2026-12-17T00:00:00Z", dialect: "v2", fail_reason: null },
  l1: {
    n_delivered: 8,
    n_settled: 8,
    n_attempts: 8,
    n_inconclusive: 0,
    n_probe_error: 0,
    p50_ms: 1,
    p95_ms: 1,
    last_purchase_id: "eip155:8453:0x01",
    observed_at: "2026-12-17T10:00:00Z",
    last_attempt_at: "2026-12-17T10:00:00Z",
  },
  l2: { status: "undeclared", declaration_hash: null, response_hash: null, diff_hash: null, missing_keys: null, observed_at: null },
  availability_7d: 1,
  availability_30d: 1,
  offer_stability: "stable",
  payees: [`eip155:8453:${PAY_TO}`],
  settlement_30d_real: 8,
  settlement_30d_raw: 8,
  settlement_30d_test: 0,
  settlement_30d_measurement: 0,
  unique_payers_30d_real: 4,
  wash_dominated: false,
};

function decisionOf(recommendation: "ALLOW" | "WARN" | "BLOCK"): DecisionResult {
  const decision = buildDecision({
    role: "payer",
    subject,
    facts,
    options: {},
    score: null,
    registry: { status: "off", tx_hash: null },
    now: NOW,
  });
  return {
    ...decision,
    recommendation,
    verified_terms: {
      purchase_id: "eip155:8453:0x01",
      pay_to: PAY_TO,
      asset: "USDC",
      amount: "1000000",
      decimals: 6,
      network: "eip155:8453",
      scheme: "exact",
      protocol: "x402",
      verified_at: "2026-12-17T10:00:00.000Z",
    },
  };
}

function throwingRegistryDeps(recommendation: "ALLOW" | "WARN" | "BLOCK"): {
  deps: CheckSellerDeps;
  calls: { count: number };
} {
  const calls = { count: 0 };
  const decision = decisionOf(recommendation);
  const deps = {
    now: () => NOW,
    resolve: (async () => ({
      resource: {
        observatory_id: subject.observatory_id,
        canonical_url: subject.canonical_url,
        method: "GET",
      },
      endpoints: [],
    })) as unknown as CheckSellerDeps["resolve"],
    decide: (async () => decision) as unknown as CheckSellerDeps["decide"],
    l1Purchases: async () => [],
    sameResourceListings: async () => [],
    loadProtectRegistryForSellers: async () => {
      calls.count += 1;
      throw new Error("protect registry snapshot exploded");
    },
  } as unknown as CheckSellerDeps;
  return { deps, calls };
}

function row(id: string) {
  const found = PROTECT_P14_DECISION_TABLE.find((x) => x.id === id);
  assert.ok(found, id);
  return found!;
}

test("D20 registry throw lets check return ALLOW WARN BLOCK and does not recommend Protect pay", async () => {
  flagsBothOn();
  for (const recommendation of ["ALLOW", "WARN", "BLOCK"] as const) {
    const { deps, calls } = throwingRegistryDeps(recommendation);
    const out = await checkSeller(deps, { url: "https://api.example.org/x", method: "GET" });
    assert.equal(calls.count > 0, true, "registry loader must run so the throw path is observed");
    assert.equal(out.recommendation, recommendation);
    const next = out.next_action as unknown as { action_kind: string };
    assert.notEqual(next.action_kind, "call_sdk_protect_pay");
  }
  assert.match(row("D20").next_action, /ALLOW\/WARN\/BLOCK/);
});

test("D20 registry throw does not 503 safe_pay_plan", async () => {
  flagsBothOn();
  const { deps } = throwingRegistryDeps("ALLOW");
  const handlers = new Map<string, (args: Record<string, unknown>) => Promise<{ isError?: boolean; structuredContent?: Record<string, unknown> }>>();
  registerVet402Tools(
    {
      registerTool: (name: string, _meta: unknown, h: (args: Record<string, unknown>) => Promise<{ isError?: boolean; structuredContent?: Record<string, unknown> }>) => {
        handlers.set(name, h);
      },
    } as never,
    {
      ...(deps as unknown as McpDeps),
      sellerPage: {} as McpDeps["sellerPage"],
      hostExtras: async () => ({}) as never,
      findAlternatives: async () => ({ fetchedAt: NOW.toISOString(), listings: [] }),
      findUntested: async () => [],
    } as unknown as McpDeps,
    { unavailable: false },
  );
  const plan = await handlers.get("safe_pay_plan")!({ url: "https://api.example.org/x", method: "GET" });
  assert.equal(plan.isError, undefined);
  const next = plan.structuredContent?.next_action as { action_kind: string };
  assert.notEqual(next.action_kind, "call_sdk_protect_pay");
  assert.equal(next.action_kind, "call_standard_x402");
  assert.equal(plan.structuredContent?.pay_original, true);
  assert.equal(plan.structuredContent?.sdk_call, null);
});

test("D20 registry throw keeps WARN on select_alternative and BLOCK on abort", async () => {
  flagsBothOn();
  for (const recommendation of ["WARN", "BLOCK"] as const) {
    const { deps } = throwingRegistryDeps(recommendation);
    const handlers = new Map<string, (args: Record<string, unknown>) => Promise<{ isError?: boolean; structuredContent?: Record<string, unknown> }>>();
    registerVet402Tools(
      {
        registerTool: (name: string, _meta: unknown, h: (args: Record<string, unknown>) => Promise<{ isError?: boolean; structuredContent?: Record<string, unknown> }>) => {
          handlers.set(name, h);
        },
      } as never,
      {
        ...(deps as unknown as McpDeps),
        sellerPage: {} as McpDeps["sellerPage"],
        hostExtras: async () => ({}) as never,
        findAlternatives: async () => ({ fetchedAt: NOW.toISOString(), listings: [] }),
        findUntested: async () => [],
      } as unknown as McpDeps,
      { unavailable: false },
    );
    const plan = await handlers.get("safe_pay_plan")!({ url: "https://api.example.org/x", method: "GET" });
    assert.equal(plan.isError, undefined, recommendation);
    const next = plan.structuredContent?.next_action as { action_kind: string };
    assert.notEqual(next.action_kind, "call_sdk_protect_pay", recommendation);
    if (recommendation === "WARN") {
      assert.equal(next.action_kind, "select_alternative");
    } else {
      assert.equal(next.action_kind, "abort");
    }
  }
});
