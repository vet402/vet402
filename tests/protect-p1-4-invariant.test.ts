// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-p1-4-invariant.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { funnelOnlySafePayPlanBody } from "@/lib/mcp/safe-pay-plan-next";
import type { NextActionV1Out } from "@/lib/mcp/schemas";
import { PROTECT_P14_INVARIANT_TABLE } from "./fixtures/protect-p1-4-decision-table";
import { handleFind } from "@/lib/find/find-handler";
import { loadSellerProtectRegistration } from "@/lib/protect/seller-registration";
import type { FindListing } from "@/lib/find/reads";
import { findSellers, registerVet402Tools, type McpDeps } from "@/lib/mcp/tools";
import { ProtectRegistryUnavailableError } from "@/lib/protect/seller-registration";
import { protectUnavailableBody } from "@/lib/protect/protect-unavailable";
import type { CheckSellerDeps } from "@/lib/mcp/check-seller-deps";
import { wilsonLower, findJudgedAttempts } from "@/lib/find/rank";

function stripMd(s: string): string {
  return s.replace(/`/g, "").replace(/^"|"$/g, "");
}

const PLAN_BASE = {
  url: "https://api.example/x",
  canonical_url: "https://api.example/x",
  not_in_catalog: false,
  recommendation: "WARN" as const,
  pay_original: true,
  pay_to: "0x1111111111111111111111111111111111111111",
  network: "eip155:8453",
  asset: null,
  last_delivered_price_usd: 1,
  suggested_max_usd: 1,
  input_shape_hash: null,
  alternatives: [],
  steps: ["legacy step"],
  signer: "caller" as const,
  sdk_call: "safePay('https://api.example/x', init, { account, maxUsd: 1 })",
  record_url: null,
  method_url: "https://vet402.com/observatory/methodology",
  as_of: new Date().toISOString(),
  rules_version: "2026-12-08.1",
};

function nextForKind(kind: string): NextActionV1Out {
  if (kind === "call_sdk_protect_pay") {
    return {
      action_kind: "call_sdk_protect_pay",
      mcp_tool: null,
      mcp_args: null,
      sdk_call: { package: "@vet402/sdk", method: "protect_pay", mode: "single-order" },
      protect_recommended: true,
      reason_code: "eligible",
    };
  }
  return {
    action_kind: kind as NextActionV1Out["action_kind"],
    mcp_tool: kind === "select_alternative" ? "find_x402_sellers" : kind === "call_mcp_tool" ? "safe_pay_plan" : null,
    mcp_args: kind === "select_alternative" ? { query: "weather" } : kind === "call_mcp_tool" ? { url: "https://api.example/x" } : null,
    sdk_call: null,
    protect_recommended: false,
    reason_code: "warn_unprotected",
  };
}

test("I01–I05: body pay_original and sdk_call match next_action for every action_kind", () => {
  process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED = "true";
  process.env.SAFE_PAY_PLAN_PROTECT_ENABLED = "true";
  for (const row of PROTECT_P14_INVARIANT_TABLE) {
    const kind = stripMd(row.action_kind);
    const out = funnelOnlySafePayPlanBody(PLAN_BASE, { next_action: nextForKind(kind) });
    assert.equal(out.pay_original, row.pay_original === "false" ? false : true, row.id);
    const expectedSdk = stripMd(row.body_sdk_call);
    if (expectedSdk === "null") assert.equal(out.sdk_call, null, row.id);
    else assert.equal(out.sdk_call, expectedSdk, row.id);
    const next = out.next_action!;
    if (kind === "abort" || kind === "select_alternative" || kind === "call_mcp_tool") {
      assert.equal(out.sdk_call, null, `${row.id}: body must not instruct pay on ${kind}`);
      assert.equal(out.pay_original, false, row.id);
    }
    if (kind === "call_standard_x402") {
      assert.equal(out.pay_original, true, row.id);
      assert.equal(out.sdk_call, null, `${row.id}: body sdk_call stays null on standard x402`);
      assert.deepEqual(out.steps, PLAN_BASE.steps, `${row.id}: standard x402 steps stay on the body`);
      assert.equal(
        out.steps.some((s) => /did not add a standard x402/i.test(s)),
        false,
        `${row.id}: body must keep the standard pay steps`,
      );
    }
    if (kind === "call_sdk_protect_pay") {
      assert.equal(next.action_kind, "call_sdk_protect_pay");
      assert.equal(out.sdk_call, "protect_pay");
      assert.equal(out.pay_original, false, row.id);
    }
  }
});

const envSaved: Record<string, string | undefined> = {};

afterEach(() => {
  for (const [k, v] of Object.entries(envSaved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const k of Object.keys(envSaved)) delete envSaved[k];
});

function setEnv(key: string, value: string | undefined) {
  if (!(key in envSaved)) envSaved[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

function paymentKinds(out: Record<string, unknown>): string[] {
  const kinds = new Set<string>();
  const next = out.next_action as { action_kind?: string; sdk_call?: { method?: string } | null } | undefined;
  if (next?.action_kind === "call_sdk_protect_pay" || next?.sdk_call?.method === "protect_pay") {
    kinds.add("protect_pay");
  }
  if (next?.action_kind === "call_standard_x402") kinds.add("standard_x402");
  const sdk = typeof out.sdk_call === "string" ? out.sdk_call : "";
  if (out.pay_original === true || sdk.includes("safePay(")) kinds.add("standard_x402");
  if (typeof out.sdk_call === "string" && out.sdk_call === "protect_pay") kinds.add("protect_pay");
  return [...kinds];
}

function sampleListing(): FindListing {
  return {
    resourceKey: "weather.example/v1/weather",
    url: "https://weather.example/v1/weather",
    description: "hourly weather forecast",
    observatoryId: "00000000-0000-4000-8000-000000000001",
    network: "eip155:8453",
    priceAsset: null, priceAmount: "10000",
    delivered30d: 10,
    paidAttempts30d: 12,
    resultUnseen30d: 0,
    lastAttemptAt: "2026-12-01T00:00:00.000Z",
    payTo: "0x1111111111111111111111111111111111111111",
  };
}

test("find blend on: registry throw returns 200 with Wilson ranking", async () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
  const listing = sampleListing();
  const wilson = wilsonLower(listing.delivered30d, findJudgedAttempts(listing));
  const res = await handleFind(new Request("https://vet402.com/api/v1/find?q=weather"), {
    findAlternatives: async () => ({ fetchedAt: "2026-12-20T00:00:00.000Z", listings: [listing] }),
    db: null,
    protectRegistrationForRequest: () =>
      loadSellerProtectRegistration(async () => {
        throw new Error("registry snapshot exploded");
      }),
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { alternatives: { wilson_lower_bound: number }[] };
  assert.equal(body.alternatives.length, 1);
  assert.equal(body.alternatives[0]!.wilson_lower_bound, wilson);
});

test("find blend on: protect_supported=true with registry throw returns 503 bridge_unavailable", async () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
  const listing = sampleListing();
  const expected = protectUnavailableBody("bridge_unavailable");
  const res = await handleFind(
    new Request("https://vet402.com/api/v1/find?q=weather&protect_supported=true"),
    {
      findAlternatives: async () => ({ fetchedAt: "2026-12-20T00:00:00.000Z", listings: [listing] }),
      db: null,
      protectRegistrationForRequest: () =>
        loadSellerProtectRegistration(async () => {
          throw new Error("registry snapshot exploded");
        }),
    },
  );
  assert.equal(res.status, 503);
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(body.code, expected.code);
  assert.equal(body.reason_code, "bridge_unavailable");
  assert.equal(body.retryable, true);
  assert.equal(body.retry_after_seconds, 30);
  assert.equal(Array.isArray(body.alternatives), false);
});

test("MCP find_x402_sellers protect_supported=true with registry throw is unavailable, not empty 200", async () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
  const listing = sampleListing();
  const expected = protectUnavailableBody("bridge_unavailable");
  const deps = {
    now: () => new Date("2026-12-20T00:00:00Z"),
    findAlternatives: async () => ({ fetchedAt: "2026-12-20T00:00:00.000Z", listings: [listing] }),
    findUntested: async () => [],
    loadProtectRegistryForSellers: async () => {
      throw new Error("registry snapshot exploded");
    },
  } as unknown as McpDeps;
  await assert.rejects(
    () => findSellers(deps, { query: "weather", protect_supported: true }),
    ProtectRegistryUnavailableError,
  );

  const handlers = new Map<
    string,
    (args: Record<string, unknown>) => Promise<{
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
      content?: { type: string; text: string }[];
    }>
  >();
  const state = { unavailable: false };
  registerVet402Tools(
    {
      registerTool: (
        name: string,
        _meta: unknown,
        h: (args: Record<string, unknown>) => Promise<{
          isError?: boolean;
          structuredContent?: Record<string, unknown>;
          content?: { type: string; text: string }[];
        }>,
      ) => {
        handlers.set(name, h);
      },
    } as never,
    deps,
    state,
  );
  const mcp = await handlers.get("find_x402_sellers")!({ query: "weather", protect_supported: true });
  assert.equal(mcp.isError, true);
  assert.equal(state.unavailable, true);
  const payload = JSON.parse(mcp.content?.[0]?.text ?? "{}") as Record<string, unknown>;
  assert.equal(payload.code, expected.code);
  assert.equal(payload.reason_code, "bridge_unavailable");
  assert.equal(payload.retryable, true);
  assert.equal(payload.retry_after_seconds, 30);
});

test("safe_pay_plan uses one registry read and one payment kind when registry throws", async () => {
  setEnv("VET402_PROTECT_PAY_FUNNEL_ENABLED", "true");
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const calls = { count: 0 };
  const handlers = new Map<
    string,
    (args: Record<string, unknown>) => Promise<{ isError?: boolean; structuredContent?: Record<string, unknown> }>
  >();
  const { PROTECT_P14_DECISION_TABLE } = await import("./fixtures/protect-p1-4-decision-table");
  const { buildDecision } = await import("@/lib/decision/decide");
  const subject = {
    type: "resource" as const,
    id: "r".repeat(64),
    endpoint_id: "e".repeat(64),
    observatory_id: "00000000-0000-0000-0000-000000000001",
    canonical_url: "https://api.example.org/x",
    method: "GET",
  };
  const decision = {
    ...buildDecision({
      role: "payer",
      subject,
      facts: {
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
        l2: {
          status: "undeclared",
          declaration_hash: null,
          response_hash: null,
          diff_hash: null,
          missing_keys: null,
          observed_at: null,
        },
        availability_7d: 1,
        availability_30d: 1,
        offer_stability: "stable",
        payees: [`eip155:8453:0x1111111111111111111111111111111111111111`],
        settlement_30d_real: 8,
        settlement_30d_raw: 8,
        settlement_30d_test: 0,
        settlement_30d_measurement: 0,
        unique_payers_30d_real: 4,
        wash_dominated: false,
      },
      options: {},
      score: null,
      registry: { status: "off", tx_hash: null },
      now: new Date("2026-12-18T00:00:00Z"),
    }),
    recommendation: "ALLOW" as const,
    verified_terms: {
      purchase_id: "eip155:8453:0x01",
      pay_to: "0x1111111111111111111111111111111111111111",
      asset: "USDC",
      amount: "1000000",
      decimals: 6,
      network: "eip155:8453",
      scheme: "exact",
      protocol: "x402",
      verified_at: "2026-12-17T10:00:00.000Z",
    },
  };
  const deps = {
    now: () => new Date("2026-12-18T00:00:00Z"),
    resolve: async () => ({
      resource: {
        observatory_id: subject.observatory_id,
        canonical_url: subject.canonical_url,
        method: "GET",
      },
      endpoints: [],
    }),
    decide: async () => decision,
    l1Purchases: async () => [],
    sameResourceListings: async () => [],
    loadProtectRegistryForSellers: async () => {
      calls.count += 1;
      throw new Error("registry snapshot exploded");
    },
  } as unknown as CheckSellerDeps;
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
      findAlternatives: async () => ({ fetchedAt: new Date().toISOString(), listings: [] }),
      findUntested: async () => [],
    } as unknown as McpDeps,
    { unavailable: false },
  );
  const plan = await handlers.get("safe_pay_plan")!({ url: "https://api.example.org/x", method: "GET" });
  assert.equal(plan.isError, undefined);
  assert.equal(calls.count, 1);
  const sc = plan.structuredContent!;
  // D20: registry throw continues as unregistered. ALLOW uses standard x402, not abort.
  assert.deepEqual(paymentKinds(sc), ["standard_x402"]);
  assert.equal((sc.next_action as { action_kind: string }).action_kind, "call_standard_x402");
  assert.equal(sc.pay_original, true);
  assert.equal(sc.sdk_call, null);
  assert.deepEqual(sc.steps, [
    "safePay checks the URL with vet402 and gets ALLOW.",
    "Your wallet signs one payment to pay_to, up to suggested_max_usd.",
    "safePay checks that the answer arrived and signs a receipt with your wallet.",
  ]);
  assert.ok(PROTECT_P14_DECISION_TABLE.find((r) => r.id === "D20"));
});