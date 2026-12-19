// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/trust-layer-p1-4-funnel-flag.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { protectPayFunnelEnabled } from "@/lib/discovery/config";
import { nextAfterCheck, nextAfterSafePayPlan } from "@/lib/discovery/next-action";
import { safePayPlanNextFields } from "@/lib/mcp/safe-pay-plan-next";

test("when funnel flag is on, ALLOW + protect uses protect_pay recommendation", () => {
  const prev = process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED;
  process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED = "true";
  assert.equal(protectPayFunnelEnabled(), true);
  const na = nextAfterCheck({
    recommendation: "ALLOW",
    notInCatalog: false,
    url: "https://api.exa.ai/search",
    protectSupported: true,
  });
  assert.equal(na.action_kind, "call_sdk_protect_pay");
  assert.equal(na.protect_recommended, true);
  if (prev === undefined) delete process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED;
  else process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED = prev;
});

test("when funnel flag is on, BLOCK next_action is abort", () => {
  const prev = process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED;
  process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED = "true";
  const na = nextAfterCheck({
    recommendation: "BLOCK",
    notInCatalog: false,
    url: "https://api.exa.ai/search",
    protectSupported: false,
  });
  assert.equal(na.action_kind, "abort");
  assert.equal(na.mcp_tool, "find_x402_sellers");
  if (prev === undefined) delete process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED;
  else process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED = prev;
});

test("when funnel flag is on, safe_pay_plan gets structured next_action", () => {
  const prev = process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED;
  process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED = "true";
  const fields = safePayPlanNextFields({
    recommendation: "ALLOW",
    notInCatalog: false,
    url: "https://api.exa.ai/search",
    protectSupported: false,
  });
  assert.equal(fields.next_action?.action_kind, "call_standard_x402");
  assert.equal(nextAfterSafePayPlan({
    recommendation: "ALLOW",
    notInCatalog: false,
    url: "https://api.exa.ai/search",
    protectSupported: false,
  }).reason_code, "seller_not_registered");
  if (prev === undefined) delete process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED;
  else process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED = prev;
});
