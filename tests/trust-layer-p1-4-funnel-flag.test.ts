// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/trust-layer-p1-4-funnel-flag.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { protectPayFunnelEnabled } from "@/lib/discovery/config";
import { trustLayerStructuredNextActionEnabled } from "@/lib/discovery/trust-layer-active";
import { nextAfterCheck, nextAfterSafePayPlan } from "@/lib/discovery/next-action";
import { evaluateProtectPlan } from "@/lib/protect/safe-pay-plan-protect";
import { safePayPlanNextFields } from "@/lib/mcp/safe-pay-plan-next";

function withFunnelOn(run: () => void) {
  const prevFunnel = process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED;
  const prevProtect = process.env.SAFE_PAY_PLAN_PROTECT_ENABLED;
  process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED = "true";
  process.env.SAFE_PAY_PLAN_PROTECT_ENABLED = "true";
  assert.equal(protectPayFunnelEnabled(), true);
  assert.equal(trustLayerStructuredNextActionEnabled(), true);
  try {
    run();
  } finally {
    if (prevFunnel === undefined) delete process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED;
    else process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED = prevFunnel;
    if (prevProtect === undefined) delete process.env.SAFE_PAY_PLAN_PROTECT_ENABLED;
    else process.env.SAFE_PAY_PLAN_PROTECT_ENABLED = prevProtect;
  }
}

/** P1-4 copies P1-3: registered unknown price stays on evaluateProtectPlan, not a local pay branch. */
test("when funnel flag is on, ALLOW + protect without resolved amount copies evaluateProtectPlan", () => {
  withFunnelOn(() => {
    const input = {
      recommendation: "ALLOW" as const,
      notInCatalog: false,
      url: "https://api.exa.ai/search",
      protectSupported: true,
      amountUsd: null as number | null,
    };
    const p13 = evaluateProtectPlan({
      recommendation: "ALLOW",
      registered: true,
      amountUsd: null,
    }).next_action;
    const check = nextAfterCheck(input);
    const plan = nextAfterSafePayPlan(input);
    for (const na of [check, plan]) {
      assert.equal(na.action_kind, p13.action_kind);
      assert.equal(na.reason_code, p13.reason_code);
      assert.equal(na.protect_recommended, p13.protect_recommended);
      assert.equal(na.sdk_call?.mode ?? null, p13.sdk_call?.mode ?? null);
      assert.notEqual(na.action_kind, "call_standard_x402");
    }
  });
});

test("when funnel flag is on, check and safe_pay_plan match evaluateProtectPlan for resolved amount", () => {
  withFunnelOn(() => {
    const input = {
      recommendation: "ALLOW" as const,
      notInCatalog: false,
      url: "https://api.exa.ai/search",
      protectSupported: true,
      amountUsd: 9,
    };
    const evalNa = evaluateProtectPlan({
      recommendation: "ALLOW",
      registered: true,
      amountUsd: 9,
    }).next_action;
    const check = nextAfterCheck(input);
    const plan = nextAfterSafePayPlan(input);
    for (const na of [check, plan]) {
      assert.equal(na.action_kind, evalNa.action_kind);
      assert.equal(na.reason_code, evalNa.reason_code);
      assert.equal(na.protect_recommended, evalNa.protect_recommended);
      assert.equal(na.sdk_call?.mode ?? null, evalNa.sdk_call?.mode ?? null);
    }
    assert.equal(check.action_kind, "call_standard_x402");
    assert.equal(check.reason_code, "above_lite_max");
  });
});

test("when funnel flag is on, ALLOW + protect with economic amount uses protect_pay", () => {
  withFunnelOn(() => {
    const na = nextAfterCheck({
      recommendation: "ALLOW",
      notInCatalog: false,
      url: "https://api.exa.ai/search",
      protectSupported: true,
      amountUsd: 2,
    });
    assert.equal(na.action_kind, "call_sdk_protect_pay");
    assert.equal(na.protect_recommended, true);
  });
});

test("when funnel flag is on, BLOCK next_action is abort", () => {
  withFunnelOn(() => {
    const na = nextAfterCheck({
      recommendation: "BLOCK",
      notInCatalog: false,
      url: "https://api.exa.ai/search",
      protectSupported: false,
    });
    assert.equal(na.action_kind, "abort");
    assert.equal(na.mcp_tool, "find_x402_sellers");
  });
});

test("when funnel flag is on, safe_pay_plan gets structured next_action", () => {
  withFunnelOn(() => {
    const fields = safePayPlanNextFields({
      recommendation: "ALLOW",
      notInCatalog: false,
      url: "https://api.exa.ai/search",
      protectSupported: false,
      amountUsd: 1,
    });
    assert.equal(fields.next_action?.action_kind, "call_standard_x402");
    assert.equal(
      nextAfterSafePayPlan({
        recommendation: "ALLOW",
        notInCatalog: false,
        url: "https://api.exa.ai/search",
        protectSupported: false,
        amountUsd: 1,
      }).reason_code,
      "seller_not_registered",
    );
  });
});
