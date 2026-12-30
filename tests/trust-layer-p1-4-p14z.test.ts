// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/trust-layer-p1-4-p14z.test.ts
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { PgDialect } from "drizzle-orm/pg-core";
import { after, test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { __setDbForTests } from "@/lib/db/client";
import { decide } from "@/lib/decision/decide";
import { invalidateDecisionCache } from "@/lib/decision/cache";
import { registerVet402Tools, type McpDeps } from "@/lib/mcp/tools";
import { jcsSerialize } from "@/lib/signing/jcs";
import {
  REGISTRY_SNAPSHOT_TYPE,
  resetProtectRegistryCacheForTests,
} from "@/lib/protect/registry-snapshot";
import { evaluateProtectPlan } from "@/lib/protect/safe-pay-plan-protect";
import { protectUnavailableBody, protectUnavailableRetryable } from "@/lib/protect/protect-unavailable";
import { runSafePayProtectEligibility } from "@/lib/protect/safe-pay-eligibility";
import { resolveFindListingRegistration } from "@/lib/protect/seller-registration";
import type { RegistryLoadResult } from "@/lib/protect/registry-snapshot";
import { failingFetch, fakeDns } from "./helpers/offline-net";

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
  invalidateDecisionCache();
  __setDbForTests(null);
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
const OBS = "00000000-0000-4000-8000-000000000099";
const API = "https://api.example.com/search";
const PAYER = "eip155:8453:0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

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

function chainProxy(): unknown {
  return new Proxy(function () {}, {
    get(_t, prop) {
      if (prop === "then") return (resolve: (v: unknown[]) => void) => resolve([]);
      return () => chainProxy();
    },
    apply() {
      return chainProxy();
    },
  });
}

function installDecideFakeDb() {
  const dialect = new PgDialect();
  const endpointRow = {
    id: OBS,
    resource_id: "a".repeat(64),
    endpoint_hash: "b".repeat(64),
    canonical_url: API,
    method: "GET",
    pay_to: PAY_TO,
    network: "eip155:8453",
    payee_id: null,
    declared_schema: null,
    raw_method: "GET",
    declared_input: null,
    listing_status: "active",
  };
  __setDbForTests({
    execute: async (q: unknown) => {
      const { sql: text } = dialect.sqlToQuery(q as Parameters<typeof dialect.sqlToQuery>[0]);
      const flat = text.replace(/\s+/g, " ").trim();
      if (/FROM x402_endpoints WHERE id =/.test(flat)) return { rows: [endpointRow] };
      if (/FROM x402_l0_probes/.test(flat)) {
        return {
          rows: [
            {
              probed_at: "2026-12-17T00:00:00.000Z",
              verdict: "pass",
              dialect: "v2",
              fail_reason: null,
              price_consistent: true,
              metadata_consistent: true,
            },
          ],
        };
      }
      if (/settlements/.test(flat)) return { rows: [{ raw: 0, real: 0, test: 0, measurement: 0, payers: 0 }] };
      return { rows: [] };
    },
    select: () => chainProxy(),
    insert: () => ({
      values: () => ({
        onConflictDoUpdate: () => ({
          then: (r: () => void) => {
            r();
            return Promise.resolve();
          },
        }),
      }),
    }),
  } as never);
}

function realDecideDeps(registryLoad?: () => Promise<RegistryLoadResult>): McpDeps {
  return {
    now: () => new Date("2026-12-20T00:00:00Z"),
    resolve: (async () => ({
      resource: {
        observatory_id: OBS,
        canonical_url: API,
        method: "GET",
      },
      endpoints: [],
    })) as unknown as McpDeps["resolve"],
    decide,
    l1Purchases: async () => [],
    sellerPage: {} as McpDeps["sellerPage"],
    hostExtras: async () => ({}) as never,
    sameResourceListings: async () => [],
    findAlternatives: async () => ({ fetchedAt: "2026-12-20T00:00:00.000Z", listings: [] }),
    findUntested: async () => [],
    ...(registryLoad ? { loadProtectRegistryForSellers: registryLoad } : {}),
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

test("p14z high1: payer decide returns endpoint pay_to as catalog_pay_to", async () => {
  installDecideFakeDb();
  const payer = await decide({ role: "payer", observatoryId: OBS, operatorBlacklist: false, skipScore: true });
  assert.ok(payer);
  assert.equal(payer.role, "payer");
  assert.equal(payer.verified_terms, null);
  assert.equal(payer.catalog_pay_to, PAY_TO);
});

test("p14z high1: payee decide after loadBuyerFacts returns the same catalog_pay_to", async (t) => {
  t.after(failingFetch());
  installDecideFakeDb();
  const payer = await decide({ role: "payer", observatoryId: OBS, operatorBlacklist: false, skipScore: true });
  invalidateDecisionCache();
  const payee = await decide({ role: "payee", observatoryId: OBS, payerId: PAYER, operatorBlacklist: false });
  assert.ok(payer);
  assert.ok(payee);
  assert.equal(payee.role, "payee");
  assert.equal(payee.catalog_pay_to, PAY_TO);
  assert.equal(payee.catalog_pay_to, payer.catalog_pay_to);
});

test("p14z: check_x402_seller never exposes catalog_pay_to (protect funnel flag off)", async () => {
  setEnv("VET402_PROTECT_PAY_FUNNEL_ENABLED", undefined);
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", undefined);
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "false");
  installDecideFakeDb();
  const handlers = register(realDecideDeps());
  const check = await handlers.get("check_x402_seller")!({ url: API, method: "GET" });
  assert.equal("catalog_pay_to" in (check.structuredContent ?? {}), false);
});

test("p14z: check_x402_seller never exposes catalog_pay_to (protect funnel flags on)", async () => {
  flagsBothOn();
  installDecideFakeDb();
  const handlers = register(realDecideDeps());
  const check = await handlers.get("check_x402_seller")!({ url: API, method: "GET" });
  assert.equal("catalog_pay_to" in (check.structuredContent ?? {}), false);
});

test("p14z high1: find-registered seller without verified_terms is registered on check, plan, and eligibility via payer decide", async () => {
  flagsBothOn();
  installDecideFakeDb();
  const registry = snapshotRegistry([{ origin: "api.example.com", deliveryKey: PAY_TO }]);
  assert.equal(resolveFindListingRegistration(registry, { url: API, payTo: PAY_TO }), "registered");

  const deps = realDecideDeps();
  const handlers = register(deps);
  const check = await handlers.get("check_x402_seller")!({ url: API, method: "GET" });
  assert.equal(check.structuredContent?.verified_terms, null);
  assert.equal("catalog_pay_to" in (check.structuredContent ?? {}), false);
  assert.equal(check.structuredContent?.protect_registration, "registered");

  const plan = await handlers.get("safe_pay_plan")!({ url: API, method: "GET", amount_usd: 1 });
  assert.equal((plan.structuredContent?.next_action as { action_kind: string }).action_kind, "call_sdk_protect_pay");

  const elig = await runSafePayProtectEligibility(deps, { url: API, amount_usd: 1 });
  assert.equal(elig.enabled, true);
  if (elig.enabled && "eval" in elig) {
    assert.equal(elig.eval.next_action.action_kind, "call_sdk_protect_pay");
  }
});

type Rec = "ALLOW" | "WARN" | "BLOCK";
type Reg = "registered" | "not_registered" | "unavailable";

const TABLE: Record<Rec, Record<Reg, { reason_code: string; retryable: boolean; action_kind: string }>> = {
  ALLOW: {
    registered: { reason_code: "eligible", retryable: false, action_kind: "call_sdk_protect_pay" },
    not_registered: { reason_code: "seller_not_registered", retryable: false, action_kind: "call_standard_x402" },
    unavailable: { reason_code: "bridge_unavailable", retryable: true, action_kind: "call_standard_x402" },
  },
  WARN: {
    registered: { reason_code: "warn_use_escrow", retryable: false, action_kind: "call_sdk_protect_pay" },
    not_registered: { reason_code: "warn_unprotected", retryable: false, action_kind: "select_alternative" },
    unavailable: { reason_code: "bridge_unavailable", retryable: true, action_kind: "select_alternative" },
  },
  BLOCK: {
    registered: { reason_code: "score_blocked", retryable: false, action_kind: "abort" },
    not_registered: { reason_code: "score_blocked", retryable: false, action_kind: "abort" },
    unavailable: { reason_code: "score_blocked", retryable: false, action_kind: "abort" },
  },
};

test("p14z high2: recommendation x registration table pins reason_code and retryable", () => {
  flagsBothOn();
  for (const recommendation of ["ALLOW", "WARN", "BLOCK"] as const) {
    for (const registration of ["registered", "not_registered", "unavailable"] as const) {
      const expected = TABLE[recommendation][registration];
      const out = evaluateProtectPlan({
        recommendation,
        registered: registration === "registered",
        registryUnavailableContinue: registration === "unavailable",
        amountUsd: 1,
        sessionEconomicOk: true,
        planUrl: API,
      });
      assert.equal(out.next_action.reason_code, expected.reason_code, `${recommendation} ${registration} reason`);
      assert.equal(out.protect.reason_code, expected.reason_code, `${recommendation} ${registration} protect`);
      assert.equal(out.next_action.action_kind, expected.action_kind, `${recommendation} ${registration} action`);
      assert.equal(
        protectUnavailableRetryable(out.next_action.reason_code),
        expected.retryable,
        `${recommendation} ${registration} retryable`,
      );
      if (expected.retryable) {
        const body = protectUnavailableBody("bridge_unavailable");
        assert.equal(body.retryable, true);
        assert.equal(body.retry_after_seconds, 30);
      }
    }
  }
});

test("p14z high: registryUnavailableContinue applies only to ALLOW and WARN", () => {
  flagsBothOn();
  const blocked = evaluateProtectPlan({
    recommendation: "BLOCK",
    registered: false,
    registryUnavailableContinue: true,
    amountUsd: 1,
    sessionEconomicOk: true,
    planUrl: API,
  });
  assert.equal(blocked.next_action.action_kind, "abort");
  assert.equal(blocked.next_action.reason_code, "score_blocked");
  assert.equal(blocked.protect.reason_code, "score_blocked");
  assert.equal(protectUnavailableRetryable(blocked.next_action.reason_code), false);

  const missing = evaluateProtectPlan({
    recommendation: null,
    registered: false,
    registryUnavailableContinue: true,
    amountUsd: 1,
    sessionEconomicOk: true,
    planUrl: API,
  });
  assert.equal(missing.next_action.action_kind, "abort");
  assert.equal(missing.next_action.reason_code, "recommendation_unavailable");
  assert.equal(missing.protect.reason_code, "recommendation_unavailable");
  assert.equal(protectUnavailableRetryable(missing.next_action.reason_code), false);
});

test("p14z high2: WARN registry unavailable on plan and eligibility is bridge_unavailable retryable", async () => {
  flagsBothOn();
  const { buildDecision } = await import("@/lib/decision/decide");
  const decision = {
    ...buildDecision({
      role: "payer",
      subject: {
        type: "resource",
        id: "r".repeat(64),
        endpoint_id: "e".repeat(64),
        observatory_id: OBS,
        canonical_url: API,
        method: "GET",
      },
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
      },
      options: {},
      score: null,
      registry: { status: "off", tx_hash: null },
      now: new Date("2026-12-20T00:00:00Z"),
    }),
    recommendation: "WARN" as const,
    catalog_pay_to: PAY_TO,
    verified_terms: null,
  };
  const deps = {
    ...realDecideDeps(async () => {
      throw new Error("snap");
    }),
    decide: (async () => decision) as unknown as McpDeps["decide"],
  } as unknown as McpDeps;

  const handlers = register(deps);
  const plan = await handlers.get("safe_pay_plan")!({ url: API, method: "GET", amount_usd: 1 });
  const planNext = plan.structuredContent?.next_action as { action_kind: string; reason_code: string };
  assert.equal(planNext.reason_code, "bridge_unavailable");
  assert.equal(planNext.action_kind, "select_alternative");
  assert.equal(protectUnavailableRetryable(planNext.reason_code), true);
  assert.equal(protectUnavailableBody("bridge_unavailable").retry_after_seconds, 30);

  const elig = await runSafePayProtectEligibility(deps, { url: API, amount_usd: 1 });
  assert.equal(elig.enabled, true);
  if (elig.enabled && "eval" in elig) {
    assert.equal(elig.eval.next_action.reason_code, "bridge_unavailable");
    assert.equal(elig.eval.next_action.action_kind, "select_alternative");
    assert.equal(protectUnavailableRetryable(elig.eval.next_action.reason_code), true);
  }
});

test("p14z medium2: eligibility reads protect registration once per request", async () => {
  flagsBothOn();
  installDecideFakeDb();
  const payer = await decide({ role: "payer", observatoryId: OBS, operatorBlacklist: false, skipScore: true });
  assert.ok(payer);
  let loads = 0;
  const counted = {
    ...realDecideDeps(async () => {
      loads += 1;
      return snapshotRegistry([{ origin: "api.example.com", deliveryKey: PAY_TO }]);
    }),
    decide: (async () => payer) as unknown as McpDeps["decide"],
  } as unknown as McpDeps;
  await runSafePayProtectEligibility(counted, { url: API, amount_usd: 1 });
  assert.equal(loads, 1);
});


