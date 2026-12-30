// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/trust-layer-p1-4-p14y.test.ts
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { after, test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { handleFind } from "@/lib/find/find-handler";
import type { FindListing } from "@/lib/find/reads";
import { findSellers, registerVet402Tools } from "@/lib/mcp/tools";
import { jcsSerialize } from "@/lib/signing/jcs";
import {
  REGISTRY_SNAPSHOT_TYPE,
  resetProtectRegistryCacheForTests,
  type RegistryLoadResult,
} from "@/lib/protect/registry-snapshot";
import { buildDecision, type DecisionResult, type DecisionSubject } from "@/lib/decision/decide";
import type { SellerFacts } from "@/lib/decision/types";
import type { McpDeps } from "@/lib/mcp/tools";
import { safePayPlanOf } from "@/lib/mcp/tools";
import { attachSafePayProtect } from "@/lib/protect/safe-pay-plan-protect";
import { protectUnavailableBody, protectUnavailableRetryable } from "@/lib/protect/protect-unavailable";
import { runSafePayProtectEligibility } from "@/lib/protect/safe-pay-eligibility";
import {
  listingRegistrationMaterialForCheck,
  listingRegistrationResolveInput,
} from "@/lib/protect/seller-registration";
import { PROTECT_P14_DECISION_TABLE } from "./fixtures/protect-p1-4-decision-table";
import {
  listingProtectRegistrationStatus,
  loadSellerProtectRegistration,
  resolveFindListingRegistration,
  resolveListingRegistration,
} from "@/lib/protect/seller-registration";
import { ProtectRegistryUnavailableError } from "@/lib/protect/seller-registration";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";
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
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
}

const PAY_TO = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function snapshotRegistry(items: { origin: string; deliveryKey: string }[]): RegistryLoadResult {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const asOf = Math.floor(Date.now() / 1000);
  const body = { type: REGISTRY_SNAPSHOT_TYPE, asOf, items: items.map((i) => ({ ...i, declarations: [] })) };
  const sig = edSign(null, Buffer.from(jcsSerialize(body), "utf8"), privateKey).toString("hex");
  const snap = { ...body, signature: `0x${sig}` };
  const der = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  setEnv("PROTECT_REGISTRY_SNAPSHOT_PUBLIC_KEY", `0x${der.subarray(der.length - 32).toString("hex")}`);
  setEnv("PROTECT_REGISTRY_SNAPSHOT_JSON", JSON.stringify(snap));
  resetProtectRegistryCacheForTests();
  return { ok: true, active: new Map(items.map((i) => [i.origin, i.deliveryKey.toLowerCase()])) };
}

const NOW = new Date("2026-12-20T00:00:00Z");
const CANONICAL = "https://api.shop.example/item";
const CALLER = "https://shop.example/item";

const subject: DecisionSubject = {
  type: "resource",
  id: "r".repeat(64),
  endpoint_id: "e".repeat(64),
  observatory_id: "00000000-0000-0000-0000-000000000001",
  canonical_url: CANONICAL,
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

function allowDecision(): DecisionResult {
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
    catalog_pay_to: PAY_TO,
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

function decisionWithoutVerified(catalogPayTo: string): DecisionResult {
  const base = allowDecision();
  return { ...base, verified_terms: null, catalog_pay_to: catalogPayTo };
}

function shopDeps(): McpDeps {
  const decision = allowDecision();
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
    sameResourceListings: async () => [],
    findAlternatives: async () => ({ fetchedAt: NOW.toISOString(), listings: [] }),
    findUntested: async () => [],
  } as unknown as McpDeps;
}

function register(deps: McpDeps) {
  const handlers = new Map<string, (args: Record<string, unknown>) => Promise<{ structuredContent?: Record<string, unknown> }>>();
  registerVet402Tools(
    {
      registerTool: (name: string, _meta: unknown, h: (args: Record<string, unknown>) => Promise<{ structuredContent?: Record<string, unknown> }>) => {
        handlers.set(name, h);
      },
    } as never,
    deps,
    { unavailable: false },
  );
  return handlers;
}

test("p14y high1: caller shop host and canonical api host both register on check and safe_pay_plan", async () => {
  flagsBothOn();
  snapshotRegistry([{ origin: "api.shop.example", deliveryKey: PAY_TO }]);
  const handlers = register(shopDeps());
  const check = await handlers.get("check_x402_seller")!({ url: CALLER, method: "GET" });
  const plan = await handlers.get("safe_pay_plan")!({ url: CALLER, method: "GET" });
  const checkNext = check.structuredContent?.next_action as { action_kind: string };
  const planNext = plan.structuredContent?.next_action as { action_kind: string };
  assert.equal(checkNext.action_kind, "call_sdk_protect_pay", "check must see registered canonical host");
  assert.equal(planNext.action_kind, "call_sdk_protect_pay", "plan must not re-key on caller host alone");
});

test("p14y D20+§3.3(d): registry unavailable ALLOW $1 keeps call_standard_x402 with bridge_unavailable", async () => {
  flagsBothOn();
  snapshotRegistry([{ origin: "api.shop.example", deliveryKey: PAY_TO }]);
  const handlers = register({
    ...shopDeps(),
    loadProtectRegistryForSellers: async () => {
      throw new Error("snap");
    },
  });
  const check = await handlers.get("check_x402_seller")!({ url: CALLER, method: "GET" });
  assert.equal(check.structuredContent?.protect_registration, "unavailable");
  assert.equal(check.structuredContent?.recommendation, "ALLOW");
  const plan = await handlers.get("safe_pay_plan")!({ url: CALLER, method: "GET", amount_usd: 1 });
  const next = plan.structuredContent?.next_action as {
    action_kind: string;
    reason_code: string;
  };
  assert.equal(next.action_kind, "call_standard_x402");
  assert.equal(next.reason_code, "bridge_unavailable");
  assert.equal(plan.structuredContent?.pay_original, true);
  assert.equal(plan.structuredContent?.sdk_call, null);
  const bridge = protectUnavailableBody("bridge_unavailable");
  assert.equal(bridge.retryable, true);
  assert.equal(bridge.retry_after_seconds, 30);
  assert.equal(protectUnavailableRetryable(next.reason_code), true);
  assert.ok(PROTECT_P14_DECISION_TABLE.find((r) => r.id === "D20_SEC3D"));
});

test("p14y high2: endpoint catalog pay_to alone registers on check, safe_pay_plan, and find", async () => {
  flagsBothOn();
  const API = "https://api.example.com/search";
  snapshotRegistry([{ origin: "api.example.com", deliveryKey: PAY_TO }]);
  const deps = {
    ...shopDeps(),
    resolve: (async () => ({
      resource: {
        observatory_id: subject.observatory_id,
        canonical_url: API,
        method: "GET",
      },
      endpoints: [],
    })) as unknown as McpDeps["resolve"],
    decide: (async () => decisionWithoutVerified(PAY_TO)) as unknown as McpDeps["decide"],
  };
  const handlers = register(deps);
  const check = await handlers.get("check_x402_seller")!({ url: API, method: "GET" });
  assert.equal(check.structuredContent?.protect_registration, "registered");
  const plan = await handlers.get("safe_pay_plan")!({ url: API, method: "GET", amount_usd: 1 });
  assert.equal((plan.structuredContent?.next_action as { action_kind: string }).action_kind, "call_sdk_protect_pay");
  const loaded = await loadSellerProtectRegistration();
  const registry = loaded.registry as Extract<RegistryLoadResult, { ok: true }>;
  assert.equal(resolveFindListingRegistration(registry, { url: API, payTo: PAY_TO }), "registered");
});

test("p14y property: one registration function matches check, plan attach, find, and eligibility", async () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  setEnv("VET402_PROTECT_PAY_FUNNEL_ENABLED", "true");
  snapshotRegistry([
    { origin: "api.shop.example", deliveryKey: PAY_TO },
    { origin: "other.example", deliveryKey: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" },
  ]);
  const loaded = await loadSellerProtectRegistration();
  assert.equal(loaded.registry.ok, true);
  const registry = loaded.registry as Extract<RegistryLoadResult, { ok: true }>;

  const cases = [
    {
      inputUrl: CALLER,
      canonicalUrl: CANONICAL,
      verifiedTermsPayTo: PAY_TO,
      endpointPayTo: PAY_TO,
      findUrl: CANONICAL,
      findPayTo: PAY_TO,
    },
    {
      inputUrl: CALLER,
      canonicalUrl: CANONICAL,
      verifiedTermsPayTo: null,
      endpointPayTo: PAY_TO,
      findUrl: CANONICAL,
      findPayTo: PAY_TO,
    },
    {
      inputUrl: "https://other.example/x",
      canonicalUrl: "https://other.example/x",
      verifiedTermsPayTo: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      endpointPayTo: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      findUrl: "https://other.example/x",
      findPayTo: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    },
  ] as const;

  for (const c of cases) {
    const material = {
      inputUrl: c.inputUrl,
      canonicalUrl: c.canonicalUrl,
      verifiedTermsPayTo: c.verifiedTermsPayTo,
      endpointPayTo: c.endpointPayTo,
    };
    const unified = resolveListingRegistration(registry, listingRegistrationResolveInput(material));
    const fromLoaded = listingProtectRegistrationStatus(loaded, material);
    assert.equal(fromLoaded, unified, `listingProtectRegistrationStatus case ${c.inputUrl}`);
    assert.equal(resolveFindListingRegistration(registry, { url: c.findUrl, payTo: c.findPayTo }), unified);

    const seller = {
      recommendation: "ALLOW",
      not_in_catalog: false,
      canonical_url: c.canonicalUrl,
      catalog_pay_to: c.endpointPayTo,
      verified_terms: c.verifiedTermsPayTo
        ? { pay_to: c.verifiedTermsPayTo, amount: "1000000", network: "eip155:8453" }
        : null,
      alternatives: [],
      inputShapeHash: null,
    } as unknown as CheckSellerOutput;
    const base = safePayPlanOf(c.inputUrl, seller);
    const withStatus = await attachSafePayProtect(c.inputUrl, base, seller, {
      sellerRegistration: loaded,
      listingRegistrationStatus: unified,
      registrationMaterial: listingRegistrationMaterialForCheck({
        inputUrl: c.inputUrl,
        canonicalUrl: c.canonicalUrl,
        verifiedTermsPayTo: c.verifiedTermsPayTo,
        catalogPayTo: c.endpointPayTo,
      }),
      amount_usd: 1,
    });
    if (unified === "registered") {
      assert.equal(withStatus.next_action.action_kind, "call_sdk_protect_pay");
    } else if (unified === "not_registered") {
      assert.equal(withStatus.next_action.reason_code, "seller_not_registered");
    }
  }

  const eligDeps = {
    ...shopDeps(),
    decide: (async () => decisionWithoutVerified(PAY_TO)) as unknown as McpDeps["decide"],
  } as unknown as McpDeps;
  const elig = await runSafePayProtectEligibility(eligDeps, { url: CANONICAL, amount_usd: 1 });
  assert.equal(elig.enabled, true);
  if (elig.enabled && "eval" in elig) {
    assert.equal(elig.eval.next_action.action_kind, "call_sdk_protect_pay");
  }
});

test("p14y low1: whitespace verified pay_to falls through to endpoint pay_to", () => {
  const registry: RegistryLoadResult = {
    ok: true,
    active: new Map([["api.example.com", PAY_TO]]),
  };
  const status = resolveListingRegistration(
    registry,
    listingRegistrationResolveInput({
      inputUrl: "https://api.example.com/x",
      canonicalUrl: "https://api.example.com/x",
      verifiedTermsPayTo: "   ",
      endpointPayTo: PAY_TO,
    }),
  );
  assert.equal(status, "registered");
});

// plan.pay_to is null on a synthetic plan but verified_terms.pay_to is set: payment routes must use verified (spec pay_to chain).
test("p14y: null plan.pay_to with verified pay_to registers when canonical host matches", async () => {
  flagsBothOn();
  snapshotRegistry([{ origin: "api.shop.example", deliveryKey: PAY_TO }]);
  const loaded = await loadSellerProtectRegistration();
  const status = listingProtectRegistrationStatus(loaded, {
    inputUrl: CALLER,
    canonicalUrl: CANONICAL,
    verifiedTermsPayTo: PAY_TO,
    endpointPayTo: PAY_TO,
  });
  assert.equal(status, "registered");
});

test("p14y medium find protect_supported registry unavailable returns 503 while check continues D20", async () => {
  flagsBothOn();
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
  const listing: FindListing = {
    resourceKey: "api.shop.example/item",
    url: CANONICAL,
    description: "item",
    observatoryId: "00000000-0000-4000-8000-00000000000a",
    network: "eip155:8453",
    priceAsset: null, priceAmount: "1000000",
    delivered30d: 10,
    paidAttempts30d: 12,
    resultUnseen30d: 0,
    lastAttemptAt: "2026-12-01T00:00:00.000Z",
    payTo: PAY_TO,
  };
  const throwLoad = () =>
    loadSellerProtectRegistration(async () => {
      throw new Error("snap");
    });

  const findRes = await handleFind(new Request("https://vet402.com/api/v1/find?q=weather&protect_supported=true"), {
    findAlternatives: async () => ({ fetchedAt: NOW.toISOString(), listings: [listing] }),
    db: null,
    protectRegistrationForRequest: throwLoad,
  });
  assert.equal(findRes.status, 503, "§3.3(d) find protect_supported keeps bridge_unavailable");

  snapshotRegistry([{ origin: "api.shop.example", deliveryKey: PAY_TO }]);
  const handlers = register({
    ...shopDeps(),
    loadProtectRegistryForSellers: async () => {
      throw new Error("snap");
    },
  });
  const check = await handlers.get("check_x402_seller")!({ url: CALLER, method: "GET" });
  assert.equal(check.structuredContent?.recommendation, "ALLOW");
  const plan = await handlers.get("safe_pay_plan")!({ url: CALLER, method: "GET" });
  assert.equal(plan.structuredContent?.recommendation, "ALLOW");
  assert.notEqual((plan.structuredContent?.next_action as { action_kind: string }).action_kind, "abort");

  const deps = {
    ...shopDeps(),
    loadProtectRegistryForSellers: async () => {
      throw new Error("snap");
    },
  } as unknown as McpDeps;
  await assert.rejects(
    () => findSellers(deps, { query: "weather", protect_supported: true }),
    ProtectRegistryUnavailableError,
  );
});