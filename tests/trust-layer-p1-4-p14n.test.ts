// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/trust-layer-p1-4-p14n.test.ts
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { agentCardForSettled } from "@/lib/a2a/agent-card";
import { inferCapabilityTags } from "@/lib/discovery/infer-capability-tags";
import { trustLayerStructuredNextActionEnabled } from "@/lib/discovery/trust-layer-active";
import { handleFind } from "@/lib/find/find-handler";
import type { FindListing } from "@/lib/find/reads";
import { findSellers, registerVet402Tools } from "@/lib/mcp/tools";
import { jcsSerialize } from "@/lib/signing/jcs";
import {
  REGISTRY_SNAPSHOT_TYPE,
  resetProtectRegistryCacheForTests,
} from "@/lib/protect/registry-snapshot";
import { buildDecision, type DecisionResult, type DecisionSubject } from "@/lib/decision/decide";
import type { SellerFacts } from "@/lib/decision/types";
import type { McpDeps } from "@/lib/mcp/tools";
import { SITE_URL } from "@/lib/site-url";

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

function flagsOff() {
  setEnv("VET402_PROTECT_PAY_FUNNEL_ENABLED", undefined);
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", undefined);
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "false");
}

function flagsFunnelOnly() {
  setEnv("VET402_PROTECT_PAY_FUNNEL_ENABLED", "true");
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", undefined);
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "false");
}

function flagsBothOn() {
  setEnv("VET402_PROTECT_PAY_FUNNEL_ENABLED", "true");
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "false");
}

const PAY_TO = "0x1111111111111111111111111111111111111111";

function installRegistry(origins: string[]) {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const asOf = Math.floor(Date.now() / 1000);
  const body = {
    type: REGISTRY_SNAPSHOT_TYPE,
    asOf,
    items: origins.map((origin) => ({ origin, deliveryKey: PAY_TO, declarations: [] })),
  };
  const sig = edSign(null, Buffer.from(jcsSerialize(body), "utf8"), privateKey).toString("hex");
  const snap = { ...body, signature: `0x${sig}` };
  const der = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  setEnv("PROTECT_REGISTRY_SNAPSHOT_PUBLIC_KEY", `0x${der.subarray(der.length - 32).toString("hex")}`);
  setEnv("PROTECT_REGISTRY_SNAPSHOT_JSON", JSON.stringify(snap));
  resetProtectRegistryCacheForTests();
}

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

function allowDecision(amountAtomic: string): DecisionResult {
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
    recommendation: "ALLOW",
    verified_terms: {
      purchase_id: "eip155:8453:0x01",
      pay_to: PAY_TO,
      asset: "USDC",
      amount: amountAtomic,
      decimals: 6,
      network: "eip155:8453",
      scheme: "exact",
      protocol: "x402",
      verified_at: "2026-12-17T10:00:00.000Z",
    },
  };
}

function planDeps(amountAtomic: string, verifiedPrice: boolean): McpDeps {
  const decision = verifiedPrice
    ? allowDecision(amountAtomic)
    : { ...allowDecision(amountAtomic), verified_terms: null };
  return {
    now: () => NOW,
    resolve: (async () => ({
      resource: {
        observatory_id: subject.observatory_id,
        canonical_url: subject.canonical_url,
        method: "GET",
      },
      endpoints: [],
    })) as unknown as McpDeps["resolve"],
    decide: (async () => decision) as unknown as McpDeps["decide"],
    l1Purchases: async () => [],
    sellerPage: {} as McpDeps["sellerPage"],
    hostExtras: async () => ({}) as never,
    protectRegisteredHosts: async () => new Set(["api.example.org"]),
    sameResourceListings: async () => [],
    findAlternatives: async () => ({ fetchedAt: NOW.toISOString(), listings: [] }),
    findUntested: async () => [],
  } as unknown as McpDeps;
}

type Handler = (args: Record<string, unknown>) => Promise<{
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content?: { type: string; text: string }[];
}>;

type ToolMeta = { outputSchema?: unknown; inputSchema?: unknown; description?: unknown };

function register(deps: McpDeps) {
  const handlers = new Map<string, Handler>();
  const metas = new Map<string, ToolMeta>();
  const fakeServer = {
    registerTool: (name: string, meta: ToolMeta, h: Handler) => {
      handlers.set(name, h);
      metas.set(name, meta);
    },
  };
  registerVet402Tools(fakeServer as never, deps, { unavailable: false });
  return { handlers, metas };
}

function paymentKinds(out: Record<string, unknown>): string[] {
  const kinds = new Set<string>();
  const next = out.next_action as { action_kind?: string; sdk_call?: { method?: string } | null } | string | undefined;
  if (typeof next === "object" && next) {
    if (next.action_kind === "call_sdk_protect_pay" || next.sdk_call?.method === "protect_pay") {
      kinds.add("protect_pay");
    }
    if (next.action_kind === "call_standard_x402") kinds.add("standard_x402");
  }
  const sdk = typeof out.sdk_call === "string" ? out.sdk_call : "";
  if (out.pay_original === true || sdk.includes("safePay(")) {
    kinds.add("standard_x402");
  }
  const steps = Array.isArray(out.steps) ? out.steps.map(String).join(" ") : "";
  if (/signs one payment to pay_to/i.test(steps) && typeof next === "object" && next?.action_kind === "call_sdk_protect_pay") {
    kinds.add("standard_x402");
  }
  const nextStep = typeof out.next_step === "string" ? out.next_step : "";
  if (/^Pay only if/i.test(nextStep) && typeof next === "object" && next?.action_kind === "call_sdk_protect_pay") {
    kinds.add("standard_x402");
  }
  return [...kinds];
}

function listing(url: string, description: string): FindListing {
  const u = new URL(url);
  return {
    resourceKey: `${u.host}${u.pathname}`.toLowerCase(),
    url,
    description,
    observatoryId: "00000000-0000-4000-8000-00000000000a",
    network: "eip155:8453",
    priceAsset: null, priceAmount: "10000",
    delivered30d: 15,
    paidAttempts30d: 18,
    resultUnseen30d: 0,
    lastAttemptAt: "2026-12-01T00:00:00.000Z",
    payTo: PAY_TO,
  };
}

test("p14n: funnel only on keeps structured next_action off", () => {
  flagsFunnelOnly();
  assert.equal(trustLayerStructuredNextActionEnabled(), false);
  flagsBothOn();
  assert.equal(trustLayerStructuredNextActionEnabled(), true);
});

test("p14n medium: funnel only on check and plan match funnel off", async () => {
  installRegistry(["api.example.org"]);
  const deps = planDeps("1000000", true);

  flagsOff();
  const off = register(deps);
  const offCheck = await off.handlers.get("check_x402_seller")!({ url: "https://api.example.org/x", method: "GET" });
  const offPlan = await off.handlers.get("safe_pay_plan")!({ url: "https://api.example.org/x", method: "GET" });
  const offPlanBad = await off.handlers.get("safe_pay_plan")!({
    url: "https://api.example.org/x",
    method: "GET",
    amount_usd: -1,
  });
  const offFind = await findSellers(deps, { query: "weather" });
  const offHttp = await handleFind(new Request("https://vet402.com/api/v1/find?q=weather"), {
    findAlternatives: async () => ({ fetchedAt: NOW.toISOString(), listings: [] }),
    db: null,
  });
  const offHttpBody = await offHttp.json();

  flagsFunnelOnly();
  const on = register(deps);
  const onCheck = await on.handlers.get("check_x402_seller")!({ url: "https://api.example.org/x", method: "GET" });
  const onPlan = await on.handlers.get("safe_pay_plan")!({ url: "https://api.example.org/x", method: "GET" });
  const onPlanBad = await on.handlers.get("safe_pay_plan")!({
    url: "https://api.example.org/x",
    method: "GET",
    amount_usd: -1,
  });
  const onFind = await findSellers(deps, { query: "weather" });
  const onHttp = await handleFind(new Request("https://vet402.com/api/v1/find?q=weather"), {
    findAlternatives: async () => ({ fetchedAt: NOW.toISOString(), listings: [] }),
    db: null,
  });
  const onHttpBody = await onHttp.json();

  assert.deepEqual(onCheck.structuredContent, offCheck.structuredContent);
  assert.equal(typeof onCheck.structuredContent?.next_action, "string");
  assert.equal("next_step" in (onCheck.structuredContent ?? {}), false);
  assert.deepEqual(onPlan.structuredContent, offPlan.structuredContent);
  assert.equal("next_action" in (onPlan.structuredContent ?? {}), false);
  assert.equal(onPlanBad.isError, offPlanBad.isError);
  assert.deepEqual(onPlanBad.structuredContent, offPlanBad.structuredContent);
  assert.deepEqual(onPlanBad.content, offPlanBad.content);
  assert.deepEqual(onFind, offFind);
  assert.deepEqual(onHttpBody, offHttpBody);
  assert.equal(on.metas.get("check_x402_seller")?.outputSchema, off.metas.get("check_x402_seller")?.outputSchema);
  assert.equal(on.metas.get("safe_pay_plan")?.outputSchema, off.metas.get("safe_pay_plan")?.outputSchema);
  assert.equal(on.metas.get("safe_pay_plan")?.inputSchema, off.metas.get("safe_pay_plan")?.inputSchema);
});

test("p14n: both on ALLOW registered $9 does not emit an SDK call", async () => {
  flagsBothOn();
  installRegistry(["api.example.org"]);
  const deps = planDeps("9000000", true);
  const { handlers } = register(deps);
  const check = await handlers.get("check_x402_seller")!({ url: "https://api.example.org/x", method: "GET" });
  const plan = await handlers.get("safe_pay_plan")!({ url: "https://api.example.org/x", method: "GET" });
  const checkNext = check.structuredContent?.next_action as { action_kind: string; reason_code: string; sdk_call: unknown };
  const planNext = plan.structuredContent?.next_action as { action_kind: string; reason_code: string; sdk_call: unknown };
  assert.equal(checkNext.action_kind, "call_standard_x402");
  assert.equal(checkNext.reason_code, "above_lite_max");
  assert.equal(checkNext.sdk_call, null);
  assert.equal(planNext.action_kind, "call_standard_x402");
  assert.equal(planNext.reason_code, "above_lite_max");
  assert.equal(planNext.sdk_call, null);
});

test("p14n: both on ALLOW registered plan has one payment instruction", async () => {
  flagsBothOn();
  installRegistry(["api.example.org"]);
  const deps = planDeps("1000000", true);
  const { handlers } = register(deps);
  const check = await handlers.get("check_x402_seller")!({ url: "https://api.example.org/x", method: "GET" });
  const plan = await handlers.get("safe_pay_plan")!({ url: "https://api.example.org/x", method: "GET" });
  assert.equal((plan.structuredContent?.next_action as { action_kind: string }).action_kind, "call_sdk_protect_pay");
  assert.deepEqual(paymentKinds(plan.structuredContent!), ["protect_pay"]);
  assert.equal((check.structuredContent?.next_action as { action_kind: string }).action_kind, "call_sdk_protect_pay");
  assert.deepEqual(paymentKinds(check.structuredContent!), ["protect_pay"]);
});

test("p14n low: weather search path with hourly forecast does not infer web-search", () => {
  const tags = inferCapabilityTags("https://weather.example/v1/search", "hourly forecast");
  assert.equal(tags.includes("web-search"), false);
});

test("p14n low: vocabulary tag attaches only when a path segment equals the tag", () => {
  assert.equal(inferCapabilityTags("https://api.example/v1/weather", "hourly forecast").includes("weather"), false);
  assert.equal(inferCapabilityTags("https://api.example/v1/web-search", "docs").includes("web-search"), false);
  assert.equal(inferCapabilityTags("https://api.example/v1/search", "web search").includes("web-search"), false);
  assert.equal(inferCapabilityTags("https://weather.example/v1", "hourly forecast").includes("weather"), false);
});

test("p14n low: agent card trust skill names GET /api/v1/agent-trust", () => {
  setEnv("AGENT_TRUST_PROFILE_ENABLED", "true");
  const skill = agentCardForSettled(17_000).skills.find((s) => s.id === "agent_trust_profile");
  assert.ok(skill);
  assert.match(skill!.description, new RegExp(`GET ${SITE_URL}/api/v1/agent-trust`));
  assert.equal(skill!.examples.includes(`GET ${SITE_URL}/api/v1/agent-trust?origin=https://api.exa.ai`), true);
});

test("p14n: find capability_tags web-search keeps a listing whose path segment is web-search", async () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
  const row = listing("https://a.example/v1/web-search", "hourly forecast");
  row.capabilityTags = ["web-search"];
  const res = await handleFind(new Request("https://vet402.com/api/v1/find?q=search&capability_tags=web-search"), {
    findAlternatives: async () => ({ fetchedAt: NOW.toISOString(), listings: [row] }),
    db: null,
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  const alt = (body.alternatives as { url: string; capability_tags: string[] }[])[0];
  assert.ok(alt);
  assert.equal(alt.url, "https://a.example/v1/web-search");
  assert.equal(alt.capability_tags.includes("web-search"), true);
});
