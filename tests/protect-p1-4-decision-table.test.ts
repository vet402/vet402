// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-p1-4-decision-table.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { agentCardForSettled } from "@/lib/a2a/agent-card";
import { nextAfterCheck } from "@/lib/discovery/next-action";
import {
  FIND_DISCOVERY_FILTER_REASON_CODE,
  parseFindDiscoveryOptions,
} from "@/lib/find/find-discovery-query";
import { handleFind } from "@/lib/find/find-handler";
import type { FindListing } from "@/lib/find/reads";
import { funnelOnlySafePayPlanBody } from "@/lib/mcp/safe-pay-plan-next";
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

function row(id: string) {
  const r = PROTECT_P14_DECISION_TABLE.find((x) => x.id === id);
  assert.ok(r, id);
  return r!;
}

test("D03 blend off rejects non-empty capability_tags before tag validation (row D03)", () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "false");
  const parsed = parseFindDiscoveryOptions(new URLSearchParams("q=search&capability_tags=not-listed"));
  assert.equal(parsed.ok, false);
  if (parsed.ok) return;
  assert.equal(parsed.error, "discovery_filter_unavailable");
  assert.equal(parsed.reason_code, FIND_DISCOVERY_FILTER_REASON_CODE);
  assert.match(row("D03").find_response, /400/);
});

test("D04 blend on plain find exposes P1-4 alternative fields (row D04)", async () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
  const listing: FindListing = {
    resourceKey: "a.example/v1/search",
    url: "https://a.example/v1/search",
    description: "Search the web",
    observatoryId: "00000000-0000-4000-8000-000000000001",
    network: "eip155:8453",
    priceAsset: null, priceAmount: "10000",
    delivered30d: 10,
    paidAttempts30d: 12,
    resultUnseen30d: 0,
    lastAttemptAt: "2026-12-01T00:00:00.000Z",
  };
  const res = await handleFind(new Request("https://vet402.com/api/v1/find?q=search"), {
    findAlternatives: async () => ({ fetchedAt: new Date().toISOString(), listings: [listing] }),
    db: null,
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  const alt = body.alternatives[0] as Record<string, unknown>;
  assert.equal("protect_supported" in alt, true);
  assert.equal("wilson_lower_bound" in alt, true);
  assert.match(row("D04").find_response, /P1-4/);
  assert.match(row("D04").find_ranking, /100/);
});

test("D10 funnel abort body has null sdk_call (row D10 / I01)", () => {
  setEnv("VET402_PROTECT_PAY_FUNNEL_ENABLED", "true");
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const base = {
    url: "https://api.example/x",
    canonical_url: "https://api.example/x",
    not_in_catalog: false,
    recommendation: "BLOCK" as const,
    pay_original: true,
    pay_to: null,
    network: null,
    asset: null,
    last_delivered_price_usd: null,
    suggested_max_usd: null,
    input_shape_hash: null,
    alternatives: [],
    steps: ["x"],
    signer: "caller" as const,
    sdk_call: "safePay(...)",
    record_url: null,
    method_url: "https://vet402.com/observatory/methodology",
    as_of: new Date().toISOString(),
    rules_version: "2026-12-08.1",
  };
  const out = funnelOnlySafePayPlanBody(base, {
    next_action: {
      action_kind: "abort",
      mcp_tool: null,
      mcp_args: null,
      sdk_call: null,
      protect_recommended: false,
      reason_code: "score_blocked",
    },
  });
  assert.equal(out.pay_original, false);
  assert.equal(out.sdk_call, null);
});

test("D12 WARN unregistered alternative mcp_args is query only (row D12)", () => {
  setEnv("VET402_PROTECT_PAY_FUNNEL_ENABLED", "true");
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const na = nextAfterCheck({
    recommendation: "WARN",
    notInCatalog: false,
    url: "https://api.example/v1/chat",
    protectSupported: false,
  });
  assert.equal(na.action_kind, "select_alternative");
  assert.equal("protect_supported" in (na.mcp_args ?? {}), false);
  assert.match(row("D12").alt_mcp_args, /query/);
});

test("D15 and D16 rows name the check amount throw outcomes", () => {
  assert.match(row("D15").next_action, /above_lite_max/);
  assert.match(row("D16").next_action, /call_sdk_protect_pay/);
});

test("D18 and D19 rows name the check amount null outcomes", () => {
  assert.match(row("D18").next_action, /above_lite_max/);
  assert.match(row("D19").next_action, /call_sdk_protect_pay/);
});

test("D20 row names registry throw continuing without Protect pay", () => {
  assert.match(row("D20").next_action, /ALLOW\/WARN\/BLOCK/);
  assert.match(row("D20").next_action, /call_sdk_protect_pay/);
});

test("D20_SEC3D row names unavailable continue with bridge_unavailable", () => {
  const r = row("D20_SEC3D");
  assert.match(r.next_action, /bridge_unavailable/);
  assert.match(r.next_action, /seller_not_registered にしない/);
  assert.match(r.input_summary, /unavailable/);
});

test("D17 funnel call_standard_x402 keeps standard pay steps (row D17 / I03)", () => {
  setEnv("VET402_PROTECT_PAY_FUNNEL_ENABLED", "true");
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const steps = [
    "safePay checks the URL with vet402 and gets ALLOW.",
    "Your wallet signs one payment to pay_to, up to suggested_max_usd.",
  ];
  const base = {
    url: "https://api.example/x",
    canonical_url: "https://api.example/x",
    not_in_catalog: false,
    recommendation: "ALLOW" as const,
    pay_original: true,
    pay_to: "0x1111111111111111111111111111111111111111",
    network: "eip155:8453",
    asset: null,
    last_delivered_price_usd: 1,
    suggested_max_usd: 1,
    input_shape_hash: null,
    alternatives: [],
    steps,
    signer: "caller" as const,
    sdk_call: "safePay(...)",
    record_url: null,
    method_url: "https://vet402.com/observatory/methodology",
    as_of: new Date().toISOString(),
    rules_version: "2026-12-08.1",
  };
  const out = funnelOnlySafePayPlanBody(base, {
    next_action: {
      action_kind: "call_standard_x402",
      mcp_tool: null,
      mcp_args: null,
      sdk_call: null,
      protect_recommended: false,
      reason_code: "seller_not_registered",
    },
  });
  assert.equal(out.pay_original, true);
  assert.equal(out.sdk_call, null);
  assert.deepEqual(out.steps, steps);
  assert.match(row("D17").find_response, /pay_original true/);
});

test("D01 agent card off flags shape (row D01)", () => {
  setEnv("VET402_PROTECT_PAY_FUNNEL_ENABLED", undefined);
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", undefined);
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "false");
  setEnv("AGENT_TRUST_PROFILE_ENABLED", undefined);
  const card = agentCardForSettled(17_000);
  assert.equal(card.version, "2026-12-12");
  assert.deepEqual(
    card.skills.map((s) => s.id),
    ["find", "check", "safe_pay_plan"],
  );
  const plan = card.skills.find((s) => s.id === "safe_pay_plan");
  assert.ok(plan);
  assert.doesNotMatch(plan!.description, /protect_pay/);
});