import assert from "node:assert/strict";
import test from "node:test";
import { checkIpRateLimitedNextStep, keylessDecisionNextStep, quotaExceededNextStep } from "@/lib/api/next-step";
import { BILLING_PLANS } from "@/lib/billing/plans";
import { DECISION_KEYLESS_LIMIT, keylessDecisionPerMinute } from "@/lib/api/keyless-limits";
import { SITE_URL } from "@/lib/site-url";

// 2026-11-29: 429 は行き止まりにしない。言う数字は正典（plans.ts・keyless-limits.ts）から作る。

test("monthly quota 429 names the plan limit and points at Billing and Pricing", () => {
  const step = quotaExceededNextStep(BILLING_PLANS.free.monthlyLimit, "free");
  assert.equal(step.upgrade_url, `${SITE_URL}/dashboard/billing`);
  assert.equal(step.pricing_url, `${SITE_URL}/pricing`);
  assert.match(step.message, /^Monthly quota of 3,000 lookups used\./);
});

test("top plan 429 does not offer an upgrade that does not exist", () => {
  const step = quotaExceededNextStep(BILLING_PLANS.scale.monthlyLimit, "scale");
  assert.equal(step.upgrade_url, undefined);
  assert.equal(step.pricing_url, `${SITE_URL}/pricing`);
  assert.doesNotMatch(step.message, /Raise the plan/);
  assert.match(step.message, /^Monthly quota of 500,000 lookups used\. Wait for the reset/);
});

test("keyless decision 429 says a key moves the call off the per-IP limit", () => {
  const step = keylessDecisionNextStep(keylessDecisionPerMinute());
  assert.equal(step.get_key_url, `${SITE_URL}/signup`);
  assert.ok(step.message.includes(`${DECISION_KEYLESS_LIMIT} a minute per IP`));
  assert.ok(step.message.includes("monthly quota"));
});

test("check IP cap 429 names paid/check and has no dashes or semicolons", () => {
  const step = checkIpRateLimitedNextStep(keylessDecisionPerMinute());
  assert.equal(step.paid_check_url, `${SITE_URL}/api/v1/paid/check`);
  assert.doesNotMatch(step.message, /[—–;]/);
});

test("public wording has no dashes or semicolons", () => {
  for (const m of [
    quotaExceededNextStep(50_000, "pro").message,
    quotaExceededNextStep(500_000, "scale").message,
    keylessDecisionNextStep(60).message,
    checkIpRateLimitedNextStep(60).message,
  ]) {
    assert.doesNotMatch(m, /[—–;]/);
  }
});
