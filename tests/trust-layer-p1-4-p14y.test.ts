// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/trust-layer-p1-4-p14y.test.ts
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { test, afterEach } from "node:test";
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
import {
  listingProtectRegistrationStatus,
  loadSellerProtectRegistration,
  resolveFindListingRegistration,
  resolveListingRegistration,
} from "@/lib/protect/seller-registration";
import { ProtectRegistryUnavailableError } from "@/lib/protect/seller-registration";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";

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

test("p14y property: resolveListingRegistration matches check, plan attach, and find rows", async () => {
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
      verifiedPayTo: PAY_TO,
      endpointPayTo: null as string | null,
      findUrl: CANONICAL,
      findPayTo: PAY_TO,
      expectFindDiffersFromCheck: false,
    },
    {
      inputUrl: CALLER,
      canonicalUrl: CANONICAL,
      verifiedPayTo: PAY_TO,
      endpointPayTo: null,
      findUrl: CANONICAL,
      findPayTo: null,
      expectFindDiffersFromCheck: true,
    },
    {
      inputUrl: "https://other.example/x",
      canonicalUrl: "https://other.example/x",
      verifiedPayTo: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      endpointPayTo: null,
      findUrl: "https://other.example/x",
      findPayTo: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      expectFindDiffersFromCheck: false,
    },
  ] as const;

  for (const c of cases) {
    const unified = resolveListingRegistration(registry, {
      inputUrl: c.inputUrl,
      canonicalUrl: c.canonicalUrl,
      verifiedPayTo: c.verifiedPayTo,
      endpointPayTo: c.endpointPayTo,
    });
    const fromLoaded = listingProtectRegistrationStatus(loaded, {
      inputUrl: c.inputUrl,
      canonicalUrl: c.canonicalUrl,
      verifiedPayTo: c.verifiedPayTo,
      endpointPayTo: c.endpointPayTo,
    });
    assert.equal(fromLoaded, unified, `listingProtectRegistrationStatus case ${c.inputUrl}`);

    const findStatus = resolveFindListingRegistration(registry, { url: c.findUrl, payTo: c.findPayTo });
    if (c.expectFindDiffersFromCheck) {
      assert.notEqual(
        findStatus,
        unified,
        "find uses endpoint pay_to only; when endpoint pay_to is null find stays not_registered while check can be registered",
      );
    } else {
      assert.equal(findStatus, unified);
    }

    const seller = {
      recommendation: "ALLOW",
      not_in_catalog: false,
      canonical_url: c.canonicalUrl,
      verified_terms: c.verifiedPayTo ? { pay_to: c.verifiedPayTo, amount: "1000000", network: "eip155:8453" } : null,
      alternatives: [],
      inputShapeHash: null,
    } as unknown as CheckSellerOutput;
    const base = safePayPlanOf(c.inputUrl, seller);
    const withStatus = await attachSafePayProtect(c.inputUrl, base, seller, {
      sellerRegistration: loaded,
      listingRegistrationStatus: unified,
      amount_usd: 1,
    });
    const registered = withStatus.protect.available || withStatus.next_action.reason_code !== "seller_not_registered";
    if (unified === "registered") {
      assert.equal(withStatus.next_action.action_kind, "call_sdk_protect_pay");
    } else if (unified === "not_registered") {
      assert.equal(withStatus.next_action.reason_code, "seller_not_registered");
    }
    void registered;
  }
});

// plan.pay_to is null on a synthetic plan but verified_terms.pay_to is set: payment routes must use verified (spec pay_to chain).
test("p14y: null plan.pay_to with verified pay_to registers when canonical host matches", async () => {
  flagsBothOn();
  snapshotRegistry([{ origin: "api.shop.example", deliveryKey: PAY_TO }]);
  const loaded = await loadSellerProtectRegistration();
  const status = listingProtectRegistrationStatus(loaded, {
    inputUrl: CALLER,
    canonicalUrl: CANONICAL,
    verifiedPayTo: PAY_TO,
    endpointPayTo: null,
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
    priceAmount: "1000000",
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