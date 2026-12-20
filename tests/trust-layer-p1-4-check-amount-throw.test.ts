// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/trust-layer-p1-4-check-amount-throw.test.ts
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { buildDecision, type DecisionResult, type DecisionSubject } from "@/lib/decision/decide";
import type { SellerFacts } from "@/lib/decision/types";
import { checkSeller } from "@/lib/mcp/tools";
import type { CheckSellerDeps } from "@/lib/mcp/check-seller-deps";
import { jcsSerialize } from "@/lib/signing/jcs";
import {
  REGISTRY_SNAPSHOT_TYPE,
  resetProtectRegistryCacheForTests,
} from "@/lib/protect/registry-snapshot";
import { PROTECT_P14_DECISION_TABLE } from "./fixtures/protect-p1-4-decision-table";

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
  setEnv("PROTECT_RANKING_BLEND_ENABLED", undefined);
  installRegistry(["api.example.org"]);
}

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

function decisionOf(amountAtomic: string | null): DecisionResult {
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
    verified_terms:
      amountAtomic === null
        ? null
        : {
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

function amountDeps(
  amountAtomic: string | null,
  resolve: () => Promise<number | null>,
): {
  deps: CheckSellerDeps;
  calls: { count: number };
} {
  const calls = { count: 0 };
  const decision = decisionOf(amountAtomic);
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
    protectRegisteredHosts: async () => new Set(["api.example.org"]),
    sameResourceListings: async () => [],
    resolveProtectPlanAmountUsd: async () => {
      calls.count += 1;
      return resolve();
    },
  } as unknown as CheckSellerDeps;
  return { deps, calls };
}

function throwingAmountDeps(amountAtomic: string | null): {
  deps: CheckSellerDeps;
  calls: { count: number };
} {
  return amountDeps(amountAtomic, async () => {
    throw new Error("protect amount resolve timeout");
  });
}

function nullAmountDeps(amountAtomic: string | null): {
  deps: CheckSellerDeps;
  calls: { count: number };
} {
  return amountDeps(amountAtomic, async () => null);
}

function row(id: string) {
  const found = PROTECT_P14_DECISION_TABLE.find((x) => x.id === id);
  assert.ok(found, id);
  return found!;
}

test("D15 check amount throw with verified $9 uses S6 above_lite_max", async () => {
  flagsBothOn();
  const { deps, calls } = throwingAmountDeps("9000000");
  const out = await checkSeller(deps, { url: "https://api.example.org/x", method: "GET" });
  assert.equal(calls.count > 0, true, "amount resolver must run so the throw path is observed");
  const next = out.next_action as unknown as { action_kind: string; reason_code: string; sdk_call: unknown };
  assert.equal(next.action_kind, "call_standard_x402");
  assert.equal(next.reason_code, "above_lite_max");
  assert.equal(next.sdk_call, null);
  assert.notEqual(next.action_kind, "call_sdk_protect_pay");
  assert.match(row("D15").next_action, /above_lite_max/);
});

test("D16 check amount throw without verified amount does not recommend Protect pay", async () => {
  flagsBothOn();
  const { deps, calls } = throwingAmountDeps(null);
  const out = await checkSeller(deps, { url: "https://api.example.org/x", method: "GET" });
  assert.equal(calls.count > 0, true, "amount resolver must run so the throw path is observed");
  const next = out.next_action as unknown as { action_kind: string; reason_code: string };
  assert.notEqual(next.action_kind, "call_sdk_protect_pay");
  assert.match(row("D16").next_action, /call_sdk_protect_pay/);
});

test("D18 check amount null with verified $9 uses S6 above_lite_max", async () => {
  flagsBothOn();
  const { deps, calls } = nullAmountDeps("9000000");
  const out = await checkSeller(deps, { url: "https://api.example.org/x", method: "GET" });
  assert.equal(calls.count > 0, true, "amount resolver must run so the null path is observed");
  const next = out.next_action as unknown as { action_kind: string; reason_code: string; sdk_call: unknown };
  assert.equal(next.action_kind, "call_standard_x402");
  assert.equal(next.reason_code, "above_lite_max");
  assert.equal(next.sdk_call, null);
  assert.notEqual(next.action_kind, "call_sdk_protect_pay");
  assert.match(row("D18").next_action, /above_lite_max/);
});

test("D19 check amount null without verified amount does not recommend Protect pay", async () => {
  flagsBothOn();
  const { deps, calls } = nullAmountDeps(null);
  const out = await checkSeller(deps, { url: "https://api.example.org/x", method: "GET" });
  assert.equal(calls.count > 0, true, "amount resolver must run so the null path is observed");
  const next = out.next_action as unknown as { action_kind: string; reason_code: string };
  assert.notEqual(next.action_kind, "call_sdk_protect_pay");
  assert.match(row("D19").next_action, /call_sdk_protect_pay/);
});
