import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  PRO_USDC_NETWORK,
  PRO_USDC_PATH,
  PRO_USDC_PAY_TO,
  PRO_USDC_PRICE_ATOMIC,
} from "@/lib/billing/pro-usdc-plan";
import { planUpgradeRequiredBody } from "@/lib/billing/seller-watch-upgrade";

test("plan upgrade 403 names the USDC payment from the Pro constants", () => {
  const body = planUpgradeRequiredBody();
  assert.equal(body.error, "plan_upgrade_required");
  assert.equal(body.x402_url, PRO_USDC_PATH);
  assert.equal(body.x402_url, "/api/v1/billing/pro/usdc");
  assert.equal(body.x402_network, PRO_USDC_NETWORK);
  assert.equal(body.x402_network, "eip155:8453");
  assert.equal(body.x402_amount, PRO_USDC_PRICE_ATOMIC);
  assert.equal(body.x402_amount, "49000000");
  assert.equal(body.x402_pay_to, PRO_USDC_PAY_TO);
});

test("webhooks, history, and the keys list use the shared plan judgment or pay body", () => {
  const webhooks = readFileSync(join(process.cwd(), "src/app/api/v1/webhooks/route.ts"), "utf8");
  const history = readFileSync(join(process.cwd(), "src/app/api/v1/agents/[agentId]/history/route.ts"), "utf8");
  const keys = readFileSync(join(process.cwd(), "src/app/api/dashboard/keys/route.ts"), "utf8");
  assert.match(webhooks, /planUpgradeRequiredBody\(\)/);
  assert.match(history, /planUpgradeRequiredBody\(\)/);
  assert.doesNotMatch(webhooks, /\{ error: "plan_upgrade_required" \}/);
  assert.doesNotMatch(history, /\{ error: "plan_upgrade_required" \}/);
  assert.match(keys, /plansEnforcedForKeys/);
  assert.doesNotMatch(keys, /plan: current\.plan/);
});

test("openapi 403 for watchlist, webhooks, and history names the x402 pay fields", () => {
  const yaml = readFileSync(join(process.cwd(), "docs/openapi.yaml"), "utf8");
  const section = (start: string, end: string) => {
    const from = yaml.indexOf(start);
    const to = yaml.indexOf(end, from + start.length);
    assert.ok(from >= 0 && to > from, start);
    return yaml.slice(from, to);
  };
  for (const [start, end] of [
    ["/api/v1/agents/{agentId}/history:", "/api/v1/events/{trustEventId}/outcome:"],
    ["/api/v1/webhooks:", "/api/v1/webhooks/{id}:"],
    ["/api/v1/watchlist:", "/api/v1/watchlist/{id}:"],
  ] as const) {
    const body = section(start, end);
    assert.match(body, /"403"/);
    for (const field of ["x402_url", "x402_network", "x402_amount", "x402_pay_to"]) {
      assert.match(body, new RegExp(field));
    }
    assert.match(body, /49000000/);
    assert.match(body, /eip155:8453/);
    assert.match(body, /0x6777E11fB0A7917b8110B7dab9188AA3F6D23986/);
  }
});
