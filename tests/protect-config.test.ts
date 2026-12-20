// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-config.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  agentTrustProfileEnabled,
  protectAgreedTermsEnabled,
  protectDeclarationV2Enabled,
  protectLiteSessionEconomicOk,
  protectRankingBlendEnabled,
  safePayPlanProtectEnabled,
} from "@/lib/protect/config";
import { mandateVerifyEnabled } from "@/lib/mandate/config";
import { parentOrderRefEnabled } from "@/lib/parent-order-ref/config";
import {
  aggregateProtectEvidence,
  type ProtectOutcomeRow,
  type PayerResolution,
} from "@/lib/protect/evidence";
import { normalizedUnitKey } from "@/lib/protect/outcome-report";
import { verifiedEmptyAffiliatedListsState } from "@/lib/protect/affiliated-lists";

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

test("SAFE_PAY_PLAN_PROTECT_ENABLED defaults to false when unset", () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", undefined);
  assert.equal(safePayPlanProtectEnabled(), false);
});

test("PROTECT_LITE_SESSION_ECONOMIC defaults to true when unset", () => {
  setEnv("PROTECT_LITE_SESSION_ECONOMIC", undefined);
  assert.equal(protectLiteSessionEconomicOk(), true);
});

test("PROTECT_RANKING_BLEND_ENABLED defaults to true when unset", () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", undefined);
  assert.equal(protectRankingBlendEnabled(), true);
});

test("PROTECT_RANKING_BLEND_ENABLED false disables blend", () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "false");
  assert.equal(protectRankingBlendEnabled(), false);
});

test("AGENT_TRUST_PROFILE_ENABLED defaults to false when unset", () => {
  setEnv("AGENT_TRUST_PROFILE_ENABLED", undefined);
  assert.equal(agentTrustProfileEnabled(), false);
});

test("AGENT_TRUST_PROFILE_ENABLED: 1 and true enable agent trust profile", () => {
  setEnv("AGENT_TRUST_PROFILE_ENABLED", "1");
  assert.equal(agentTrustProfileEnabled(), true);
  setEnv("AGENT_TRUST_PROFILE_ENABLED", "true");
  assert.equal(agentTrustProfileEnabled(), true);
});

test("PROTECT_DECLARATION_V2_ENABLED defaults to false when unset", () => {
  setEnv("PROTECT_DECLARATION_V2_ENABLED", undefined);
  assert.equal(protectDeclarationV2Enabled(), false);
});

test("MANDATE_VERIFY_ENABLED defaults to false when unset", () => {
  setEnv("MANDATE_VERIFY_ENABLED", undefined);
  assert.equal(mandateVerifyEnabled(), false);
});

test("MANDATE_VERIFY_ENABLED: 1 and true enable verify_mandate", () => {
  setEnv("MANDATE_VERIFY_ENABLED", "1");
  assert.equal(mandateVerifyEnabled(), true);
  setEnv("MANDATE_VERIFY_ENABLED", "true");
  assert.equal(mandateVerifyEnabled(), true);
});

test("PROTECT_AGREED_TERMS_ENABLED defaults to false when unset", () => {
  setEnv("PROTECT_AGREED_TERMS_ENABLED", undefined);
  assert.equal(protectAgreedTermsEnabled(), false);
});

test("PARENT_ORDER_REF_ENABLED defaults to false when unset", () => {
  setEnv("PARENT_ORDER_REF_ENABLED", undefined);
  assert.equal(parentOrderRefEnabled(), false);
});

test("PROTECT_RANKING_BLEND_ENABLED: 1 and true enable blend", () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "1");
  assert.equal(protectRankingBlendEnabled(), true);
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
  assert.equal(protectRankingBlendEnabled(), true);
});

function qualifiedEvidence(vet402WilsonLb: number) {
  const rows: ProtectOutcomeRow[] = [];
  const payers = new Map<string, PayerResolution>();
  for (let j = 0; j < 10; j++) {
    const h = `0x${(j + 20).toString(16).padStart(2, "0")}${"dd".repeat(31)}`;
    rows.push({
      idempotencyKey: h,
      paymentInfoHash: h,
      itemIndex: null,
      lane: "lite",
      amount: "1000000",
      verdict: "pass",
      reasonCodes: [],
      captureTxHash: null,
      voidTxHash: null,
      decidedAt: new Date().toISOString(),
      affiliated: false,
      origin: "seller.example",
      receiver: "0xffffffffffffffffffffffffffffffffffffffff",
      chain: "eip155:8453",
    });
    payers.set(normalizedUnitKey(h, null), { payerKey: `blend-pk${j}`, unresolved: false, amountAtomic: 1n });
  }
  return aggregateProtectEvidence({
    rows,
    payerByUnitKey: payers,
    observedAt: new Date(),
    vet402WilsonLb,
    vet402Settled30d: 1,
    affiliatedLists: verifiedEmptyAffiliatedListsState(),
  });
}

test("explicit blend off: qualified Protect evidence does not blend into ranking lower bound", () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "false");
  const vet402Wilson = 0.42;
  const ev = qualifiedEvidence(vet402Wilson);
  assert.equal(ev.status, "qualified");
  assert.equal(ev.blend_applied, false);
  assert.equal(ev.blend_weight, 0);
  assert.equal(ev.protect_adjusted_lower_bound, vet402Wilson);
});

test("default on: qualified Protect evidence blends into ranking lower bound", () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", undefined);
  const vet402Wilson = 0.42;
  const ev = qualifiedEvidence(vet402Wilson);
  assert.equal(ev.status, "qualified");
  assert.equal(ev.blend_applied, true);
  assert.ok(ev.blend_weight > 0);
  assert.notEqual(ev.protect_adjusted_lower_bound, vet402Wilson);
});

test("when blend is enabled, qualified evidence applies Wilson blend", () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
  const vet402Wilson = 0.42;
  const ev = qualifiedEvidence(vet402Wilson);
  assert.equal(ev.status, "qualified");
  assert.equal(ev.blend_applied, true);
  assert.ok(ev.blend_weight > 0);
  assert.notEqual(ev.protect_adjusted_lower_bound, vet402Wilson);
});