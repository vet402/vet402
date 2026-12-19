// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/trust-layer-p1-4-funnel-flag.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { protectPayFunnelEnabled } from "@/lib/discovery/config";
import { nextAfterCheck } from "@/lib/discovery/next-action";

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