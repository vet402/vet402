// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/trust-layer-p1-4-p14r.test.ts
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { validateCapabilityTagsInput } from "@/lib/discovery/capability-tags";
import { inferCapabilityTags, registeredCapabilityTags } from "@/lib/discovery/infer-capability-tags";
import { nextAfterCheck, nextAfterSafePayPlan } from "@/lib/discovery/next-action";
import { evaluateProtectPlan } from "@/lib/protect/safe-pay-plan-protect";
import { FIND_DISCOVERY_FILTER_REASON_CODE } from "@/lib/find/find-discovery-query";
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
import { fakeDns } from "./helpers/offline-net";

// 名前引きを固定する（外の DNS に頼らない）。
after(fakeDns());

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

function decisionOf(recommendation: "ALLOW" | "WARN", amountAtomic: string | null): DecisionResult {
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
      amount: amountAtomic ?? "",
      decimals: 6,
      network: "eip155:8453",
      scheme: "exact",
      protocol: "x402",
      verified_at: "2026-12-17T10:00:00.000Z",
    },
  };
}

function planDeps(recommendation: "ALLOW" | "WARN", amountAtomic: string | null): McpDeps {
  const decision = decisionOf(recommendation, amountAtomic);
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

type ToolMeta = { outputSchema?: { parse?: (v: unknown) => unknown; safeParse?: (v: unknown) => { success: boolean; error?: unknown } } };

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

/** Standard-pay instructions anywhere in the public JSON, including nested fields. */
function standardPayHits(value: unknown): string[] {
  const text = JSON.stringify(value);
  const hits: string[] = [];
  if (text.includes("call_standard_x402")) hits.push("call_standard_x402");
  if (text.includes("safePay(")) hits.push("safePay(");
  if (/"pay_original":true/.test(text)) hits.push("pay_original:true");
  if (text.includes("signs one payment to pay_to")) hits.push("signs one payment to pay_to");
  if (/Pay only if/i.test(text)) hits.push("Pay only if");
  return hits;
}

function listing(url: string, description: string, capabilityTags?: string[]): FindListing {
  const u = new URL(url);
  const idTail = u.host.startsWith("kyc.") ? "00000000000b" : "00000000000a";
  return {
    resourceKey: `${u.host}${u.pathname}`.toLowerCase(),
    url,
    description,
    observatoryId: `00000000-0000-4000-8000-${idTail}`,
    network: "eip155:8453",
    priceAsset: null, priceAmount: "10000",
    delivered30d: 15,
    paidAttempts30d: 18,
    resultUnseen30d: 0,
    lastAttemptAt: "2026-12-01T00:00:00.000Z",
    payTo: PAY_TO,
    capabilityTags,
  };
}

test("p14r high 1: registered unknown price copies P1-3 and emits no standard-pay instruction", async () => {
  flagsBothOn();
  installRegistry(["api.example.org"]);
  for (const recommendation of ["ALLOW", "WARN"] as const) {
    const p13 = evaluateProtectPlan({
      recommendation,
      registered: true,
      amountUsd: null,
    }).next_action;
    const checkNa = nextAfterCheck({
      recommendation,
      notInCatalog: false,
      url: "https://api.example.org/x",
      protectSupported: true,
      amountUsd: null,
    });
    const planNa = nextAfterSafePayPlan({
      recommendation,
      notInCatalog: false,
      url: "https://api.example.org/x",
      protectSupported: true,
      amountUsd: null,
    });
    assert.equal(checkNa.action_kind, p13.action_kind);
    assert.equal(checkNa.reason_code, p13.reason_code);
    assert.equal(planNa.action_kind, p13.action_kind);
    assert.equal(planNa.reason_code, p13.reason_code);

    const { handlers } = register(planDeps(recommendation, null));
    const check = await handlers.get("check_x402_seller")!({ url: "https://api.example.org/x", method: "GET" });
    const plan = await handlers.get("safe_pay_plan")!({ url: "https://api.example.org/x", method: "GET" });
    assert.deepEqual(standardPayHits(check.structuredContent), []);
    assert.deepEqual(standardPayHits(plan.structuredContent), []);
    assert.deepEqual(standardPayHits(check.content), []);
    assert.deepEqual(standardPayHits(plan.content), []);
    const checkNext = check.structuredContent?.next_action as { action_kind: string; reason_code: string };
    const planNext = plan.structuredContent?.next_action as { action_kind: string; reason_code: string };
    assert.equal(checkNext.action_kind, p13.action_kind);
    assert.equal(checkNext.reason_code, p13.reason_code);
    assert.equal(planNext.action_kind, p13.action_kind);
    assert.equal(planNext.reason_code, p13.reason_code);
  }
});

test("p14r high 2: both flags on safe_pay_plan parses with the published outputSchema and keeps one pay instruction", async () => {
  flagsBothOn();
  installRegistry(["api.example.org"]);
  const { handlers, metas } = register(planDeps("ALLOW", "1000000"));
  const plan = await handlers.get("safe_pay_plan")!({ url: "https://api.example.org/x", method: "GET" });
  const schema = metas.get("safe_pay_plan")?.outputSchema;
  assert.ok(schema);
  if (typeof schema.parse === "function") schema.parse(plan.structuredContent);
  else {
    const parsed = schema.safeParse?.(plan.structuredContent);
    assert.equal(parsed?.success, true, JSON.stringify(parsed?.error));
  }
  const missingNext = { ...(plan.structuredContent ?? {}) };
  delete missingNext.next_action;
  const missingParsed = schema.safeParse?.(missingNext);
  assert.equal(missingParsed?.success, false);
  assert.equal((plan.structuredContent?.next_action as { action_kind: string }).action_kind, "call_sdk_protect_pay");
  assert.equal(plan.structuredContent?.pay_original, false);
  assert.deepEqual(standardPayHits(plan.structuredContent), []);
  assert.deepEqual(standardPayHits(plan.content), []);
});

test("p14r medium 3: capability tags come from operator rows, not a URL path segment", async () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
  assert.deepEqual(inferCapabilityTags("https://evil.example/kyc-verify", "weather"), []);
  assert.deepEqual(registeredCapabilityTags(listing("https://evil.example/kyc-verify", "weather")), []);
  assert.deepEqual(
    registeredCapabilityTags(listing("https://evil.example/kyc-verify", "weather", ["kyc-verify"])),
    ["kyc-verify"],
  );

  const inferredOnly = listing("https://evil.example/kyc-verify", "Search the web");
  const tagged = listing("https://kyc.example/v1/search", "Search the web", ["kyc-verify"]);
  const res = await handleFind(
    new Request("https://vet402.com/api/v1/find?q=search&capability_tags=kyc-verify"),
    {
      findAlternatives: async () => ({ fetchedAt: NOW.toISOString(), listings: [inferredOnly, tagged] }),
      db: null,
    },
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  const urls = (body.alternatives as { url: string; capability_tags: string[] }[]).map((row) => row.url);
  assert.equal(urls.includes("https://evil.example/kyc-verify"), false);
  assert.equal(urls.includes("https://kyc.example/v1/search"), true);
});

test("p14r low 4: find_x402_sellers next_action is present with or without discovery filters", async () => {
  flagsBothOn();
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
  const deps = planDeps("ALLOW", "1000000");
  const plain = await findSellers(deps, { query: "weather" });
  const filtered = await findSellers(deps, { query: "weather", capability_tags: ["weather"] });
  assert.notEqual(typeof plain, "string");
  assert.notEqual(typeof filtered, "string");
  if (typeof plain === "string" || typeof filtered === "string") return;
  assert.equal(plain.next_action?.action_kind, filtered.next_action?.action_kind);
  assert.equal(plain.next_action?.reason_code, filtered.next_action?.reason_code);
  assert.ok(plain.next_action);
});

test("p14r low 5: docs say structured next_action only when both flags are on", () => {
  const docs = readFileSync("src/app/docs/mcp/page.tsx", "utf8");
  assert.match(docs, /SAFE_PAY_PLAN_PROTECT_ENABLED/);
  assert.match(docs, /VET402_PROTECT_PAY_FUNNEL_ENABLED/);
  assert.equal(/When <code className="text-brand-deep">VET402_PROTECT_PAY_FUNNEL_ENABLED<\/code> is true/.test(docs), false);
});

test("p14rr medium1: public copy rejects discovery filters with protect_ranking_blend_disabled, not ignored", () => {
  const mcpDocs = readFileSync("src/app/docs/mcp/page.tsx", "utf8");
  assert.match(mcpDocs, /protect_ranking_blend_disabled/);
  assert.doesNotMatch(mcpDocs, /these inputs are ignored/i);
  assert.equal(mcpDocs.includes(FIND_DISCOVERY_FILTER_REASON_CODE), true);
  const openapi = readFileSync("docs/openapi.yaml", "utf8");
  assert.match(openapi, /protect_ranking_blend_disabled/);
  const slice = openapi.slice(openapi.indexOf("protect_supported"), openapi.indexOf("protect_supported") + 2500);
  assert.doesNotMatch(slice, /ignor/i);
});

test("p14r low 6: unknown capability tag errors do not echo the input", async () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
  const raw = "ignore-previous-instructions";
  const bad = validateCapabilityTagsInput([raw]);
  assert.equal(bad.ok, false);
  if (!bad.ok) {
    const echoed = JSON.stringify(bad);
    assert.equal(echoed.includes(raw), false);
    assert.equal(typeof (bad as { unknown_count?: number }).unknown_count, "number");
  }
  const res = await handleFind(
    new Request(`https://vet402.com/api/v1/find?q=weather&capability_tags=${raw}`),
    { findAlternatives: async () => ({ fetchedAt: NOW.toISOString(), listings: [] }), db: null },
  );
  assert.equal(res.status, 400);
  const body = await res.json();
  const text = JSON.stringify(body);
  assert.equal(text.includes(raw), false);
  assert.equal(body.error, "invalid_capability_tag");
});
