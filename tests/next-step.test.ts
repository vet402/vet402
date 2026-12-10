import assert from "node:assert/strict";
import test from "node:test";
import { checkIpRateLimitedNextStep, keylessDecisionNextStep, mcpCheckRateLimitedNextStep, quotaExceededNextStep } from "@/lib/api/next-step";
import { apiDocEndpoints } from "@/lib/docs/api-endpoints-data";
import { MCP_BUCKET_WINDOW_MS, MCP_DEFAULT_PER_MIN, mcpBucketLimit, mcpBucketWindowMs, mcpCapPhrase } from "@/lib/mcp/public-limits";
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
    mcpCheckRateLimitedNextStep().message,
  ]) {
    assert.doesNotMatch(m, /[—–;]/);
  }
});

test("MCP seller 429 names the mcp bucket limit, and REST /check keeps its own sentence", () => {
  const prev = process.env.MCP_RATE_PER_MIN;
  try {
    delete process.env.MCP_RATE_PER_MIN;
    assert.equal(mcpBucketWindowMs(), MCP_BUCKET_WINDOW_MS);
    assert.equal(mcpBucketWindowMs(), 60_000);
    assert.equal(mcpBucketLimit(), MCP_DEFAULT_PER_MIN);
    assert.equal(mcpCapPhrase(120, 60_000), "120 a minute");
    assert.equal(mcpCapPhrase(120, 120_000), "120 every 2 minutes");
    const mcp = mcpCheckRateLimitedNextStep();
    const rest = checkIpRateLimitedNextStep();
    assert.match(mcp.message, /limited to 120 a minute per IP/);
    assert.match(mcp.message, /an API key does not raise this cap/);
    assert.doesNotMatch(mcp.message, /GET \/api\/v1\/check/);
    assert.doesNotMatch(mcp.message, /(?<!\d)60(?!\d)/);
    assert.equal(mcp.paid_check_url, rest.paid_check_url);
    assert.equal(mcp.paid_check_price_usdc, rest.paid_check_price_usdc);
    assert.equal(mcp.paid_check_network, rest.paid_check_network);
    assert.match(rest.message, /limited to 60 a minute per IP on GET \/api\/v1\/check/);

    process.env.MCP_RATE_PER_MIN = "7";
    assert.equal(mcpBucketLimit(), 7);
    const overridden = mcpCheckRateLimitedNextStep();
    assert.match(overridden.message, /limited to 7 a minute per IP/);
    assert.doesNotMatch(overridden.message, /(?<!\d)60(?!\d)/);
    assert.doesNotMatch(overridden.message, /120/);
    assert.equal(overridden.paid_check_url, rest.paid_check_url);

    process.env.MCP_RATE_PER_MIN = "nope";
    assert.equal(mcpBucketLimit(), MCP_DEFAULT_PER_MIN);
    assert.match(mcpCheckRateLimitedNextStep().message, /limited to 120 a minute per IP/);

    delete process.env.MCP_RATE_PER_MIN;
    const note = apiDocEndpoints().find((ep) => ep.path === "/api/mcp")?.note;
    if (typeof note !== "string") assert.fail("mcp endpoint note is not a string");
    const live = mcpCheckRateLimitedNextStep().message;
    assert.ok(note.includes(live));
    assert.match(note, /120 a minute per IP/);
    assert.doesNotMatch(note, /GET \/api\/v1\/check/);
  } finally {
    if (prev === undefined) delete process.env.MCP_RATE_PER_MIN;
    else process.env.MCP_RATE_PER_MIN = prev;
  }
});
