// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-p1-4-reference-diff.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseFindDiscoveryOptions } from "@/lib/find/find-discovery-query";
import { nextAfterCheck } from "@/lib/discovery/next-action";
import { funnelOnlySafePayPlanBody } from "@/lib/mcp/safe-pay-plan-next";
import {
  referenceAltFindMcpArgs,
  referenceFindDiscoveryGate,
  referenceFunnelBodyForActionKind,
} from "./fixtures/protect-p1-4-reference";

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

test("reference vs parseFindDiscoveryOptions on generated blend/protect/tags inputs", () => {
  const rng = mulberry32(20261220);
  for (let i = 0; i < 200; i++) {
    const blendOn = rng() < 0.5;
    const prev = process.env.PROTECT_RANKING_BLEND_ENABLED;
    if (blendOn) process.env.PROTECT_RANKING_BLEND_ENABLED = "true";
    else process.env.PROTECT_RANKING_BLEND_ENABLED = "false";

    const protectRoll = rng();
    const protectParam =
      protectRoll < 0.33 ? undefined : protectRoll < 0.66 ? "false" : "true";
    const tagRoll = rng();
    const tagsParam =
      tagRoll < 0.25 ? undefined : tagRoll < 0.5 ? "" : tagRoll < 0.75 ? "weather" : "not-listed";

    const params = new URLSearchParams("q=search");
    if (protectParam !== undefined) params.set("protect_supported", protectParam);
    if (tagsParam !== undefined) params.set("capability_tags", tagsParam);

    const ref = referenceFindDiscoveryGate({
      blendOn,
      protectSupported: protectParam === "true",
      capabilityTags: tagsParam === undefined || tagsParam === "" ? [] : tagsParam.split(","),
    });

    const impl = parseFindDiscoveryOptions(params);
    if (ref.kind === "blend_disabled") {
      assert.equal(impl.ok, false, `case ${i}`);
      if (!impl.ok) assert.equal(impl.error, "discovery_filter_unavailable");
    } else if (ref.kind === "invalid_capability_tag") {
      assert.equal(impl.ok, false);
    } else {
      assert.equal(impl.ok, true, `case ${i}`);
      if (impl.ok) {
        assert.equal(impl.options.extended, ref.blendOn);
        assert.equal(impl.options.filterActive, ref.filterActive);
      }
    }

    if (prev === undefined) delete process.env.PROTECT_RANKING_BLEND_ENABLED;
    else process.env.PROTECT_RANKING_BLEND_ENABLED = prev;
  }
});

test("reference alternative mcp_args matches nextAfterCheck WARN path", () => {
  process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED = "true";
  process.env.SAFE_PAY_PLAN_PROTECT_ENABLED = "true";
  const url = "https://api.example/v1/chat/weather";
  const na = nextAfterCheck({
    recommendation: "WARN",
    notInCatalog: false,
    url,
    protectSupported: false,
  });
  assert.deepEqual(na.mcp_args, referenceAltFindMcpArgs(na.mcp_args?.query as string));
});

const ACTION_KINDS = [
  "abort",
  "select_alternative",
  "call_standard_x402",
  "call_mcp_tool",
  "call_sdk_protect_pay",
] as const;

test("reference funnel body matches funnelOnlySafePayPlanBody for each action_kind", () => {
  process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED = "true";
  process.env.SAFE_PAY_PLAN_PROTECT_ENABLED = "true";
  const base = {
    url: "https://api.example/x",
    canonical_url: "https://api.example/x",
    not_in_catalog: false,
    recommendation: "WARN" as const,
    pay_original: true,
    pay_to: null,
    network: null,
    asset: null,
    last_delivered_price_usd: 1,
    suggested_max_usd: 1,
    input_shape_hash: null,
    alternatives: [],
    steps: ["legacy"],
    signer: "caller" as const,
    sdk_call: "safePay(...)",
    record_url: null,
    method_url: "https://vet402.com/observatory/methodology",
    as_of: new Date().toISOString(),
    rules_version: "2026-12-08.1",
  };

  for (const kind of ACTION_KINDS) {
    const expected = referenceFunnelBodyForActionKind(kind);
    const next =
      kind === "call_sdk_protect_pay"
        ? {
            action_kind: kind,
            mcp_tool: null,
            mcp_args: null,
            sdk_call: { package: "@vet402/sdk" as const, method: "protect_pay" as const, mode: "single-order" as const },
            protect_recommended: true,
            reason_code: "eligible",
          }
        : {
            action_kind: kind,
            mcp_tool: kind === "select_alternative" ? ("find_x402_sellers" as const) : null,
            mcp_args: kind === "select_alternative" ? { query: "x402" } : null,
            sdk_call: null,
            protect_recommended: false,
            reason_code: "score_blocked",
          };
    const out = funnelOnlySafePayPlanBody(base, { next_action: next });
    assert.equal(out.pay_original, expected.pay_original, kind);
    assert.equal(out.sdk_call, expected.sdk_call, kind);
  }
});