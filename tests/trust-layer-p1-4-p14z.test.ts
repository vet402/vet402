// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/trust-layer-p1-4-p14z.test.ts
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { PgDialect } from "drizzle-orm/pg-core";
import { test, afterEach } from "node:test";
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
import { runSafePayProtectEligibility } from "@/lib/protect/safe-pay-eligibility";
import { resolveFindListingRegistration } from "@/lib/protect/seller-registration";
import type { RegistryLoadResult } from "@/lib/protect/registry-snapshot";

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

test("p14z high1: payee decide after loadBuyerFacts returns the same catalog_pay_to", async () => {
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

test("p14z high1: find-registered seller without verified_terms is registered on check, plan, and eligibility via payer decide", async () => {
  flagsBothOn();
  installDecideFakeDb();
  const registry = snapshotRegistry([{ origin: "api.example.com", deliveryKey: PAY_TO }]);
  assert.equal(resolveFindListingRegistration(registry, { url: API, payTo: PAY_TO }), "registered");

  const deps = realDecideDeps();
  const handlers = register(deps);
  const check = await handlers.get("check_x402_seller")!({ url: API, method: "GET" });
  assert.equal(check.structuredContent?.verified_terms, null);
  assert.equal(check.structuredContent?.catalog_pay_to, PAY_TO);
  assert.equal(check.structuredContent?.protect_registration, "registered");

  const plan = await handlers.get("safe_pay_plan")!({ url: API, method: "GET", amount_usd: 1 });
  assert.equal((plan.structuredContent?.next_action as { action_kind: string }).action_kind, "call_sdk_protect_pay");

  const elig = await runSafePayProtectEligibility(deps, { url: API, amount_usd: 1 });
  assert.equal(elig.enabled, true);
  if (elig.enabled && "eval" in elig) {
    assert.equal(elig.eval.next_action.action_kind, "call_sdk_protect_pay");
  }
});

