// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/trust-layer-p1-4-flags-off-check-plan.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { trustLayerStructuredNextActionEnabled } from "@/lib/discovery/trust-layer-active";
import { checkSellerNextFields } from "@/lib/mcp/check-seller-next";
import { safePayPlanOf } from "@/lib/mcp/tools";
import { safePayPlanOutputLegacy } from "@/lib/mcp/schemas";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";
import { verdictNextStep } from "@/lib/decision/verdict-next-step";

const saved: Record<string, string | undefined> = {};

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const k of Object.keys(saved)) delete saved[k];
});

function clearTrustFlags() {
  for (const k of [
    "VET402_PROTECT_PAY_FUNNEL_ENABLED",
    "PROTECT_RANKING_BLEND_ENABLED",
    "SAFE_PAY_PLAN_PROTECT_ENABLED",
  ]) {
    if (!(k in saved)) saved[k] = process.env[k];
    if (k === "PROTECT_RANKING_BLEND_ENABLED") process.env[k] = "false";
    else delete process.env[k];
  }
}

function stubSeller(): CheckSellerOutput {
  return {
    evidence_age: null,
    canonical_url: "https://api.exa.ai/search",
    method: "GET",
    not_in_catalog: false,
    recommendation: "ALLOW",
    reason_codes: [],
    reasons: [],
    refunds: null,
    delivery: null,
    l0_status: "pass",
    verified_terms: {
      amount: "370000",
      pay_to: "0x1111111111111111111111111111111111111111",
      network: "eip155:8453",
      asset: "USDC",
      purchase_id: "p1",
      verified_at: "2026-01-01T00:00:00.000Z",
      decimals: 6,
      scheme: "exact",
      protocol: "x402",
    },
    verified_pay_to_by_network: [],
    pay_to_flags: [],
    spending_halted: null,
    freshness: null,
    l1_purchases: [],
    same_host_listings: [],
    same_resource_listings: [],
    related_listings: [],
    listing_sources: [],
    note: null,
    record_url: "https://vet402.com/r",
    diagnose_url: null,
    method_url: "https://vet402.com/m",
    as_of: "2026-01-01T00:00:00.000Z",
    truncated: false,
    next_action: null,
    rules_version: "v",
    alternatives: [],
    inputShapeHash: null,
  };
}

test("flags off: trustLayerStructuredNextActionEnabled is false", () => {
  clearTrustFlags();
  assert.equal(trustLayerStructuredNextActionEnabled(), false);
});

test("ranking blend on without pay funnel: check next_action stays legacy string", () => {
  clearTrustFlags();
  process.env.PROTECT_RANKING_BLEND_ENABLED = "true";
  assert.equal(trustLayerStructuredNextActionEnabled(), false);
  const legacy = verdictNextStep("ALLOW", []);
  const fields = checkSellerNextFields({
    recommendation: "ALLOW",
    notInCatalog: false,
    url: "https://api.exa.ai/search",
    protectSupported: true,
    legacyNext: legacy,
  });
  assert.equal(typeof fields.next_action, "string");
  assert.equal(fields.next_action, legacy);
  assert.equal("next_step" in fields, false);
});

test("flags off: check next_action stays legacy string not object", () => {
  clearTrustFlags();
  const legacy = verdictNextStep("ALLOW", []);
  const fields = checkSellerNextFields({
    recommendation: "ALLOW",
    notInCatalog: false,
    url: "https://api.exa.ai/search",
    protectSupported: true,
    legacyNext: legacy,
  });
  assert.equal(typeof fields.next_action, "string");
  assert.equal(fields.next_action, legacy);
  assert.equal("next_step" in fields, false);
});

test("flags off: safePayPlanOf matches legacy output schema without next_action", () => {
  clearTrustFlags();
  const plan = safePayPlanOf("https://api.exa.ai/search", stubSeller());
  assert.equal("next_action" in plan, false);
  assert.doesNotThrow(() => safePayPlanOutputLegacy.parse(plan));
});

test("flags off: legacy checkSellerOutput expects string next_action", () => {
  clearTrustFlags();
  const legacy = verdictNextStep("WARN", []);
  const fields = checkSellerNextFields({
    recommendation: "WARN",
    notInCatalog: false,
    url: "https://api.exa.ai/search",
    protectSupported: true,
    legacyNext: legacy,
  });
  const parsed = z.string().nullable().parse(fields.next_action);
  assert.equal(parsed, legacy);
});