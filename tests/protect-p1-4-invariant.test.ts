// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-p1-4-invariant.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { funnelOnlySafePayPlanBody } from "@/lib/mcp/safe-pay-plan-next";
import type { NextActionV1Out } from "@/lib/mcp/schemas";
import { PROTECT_P14_INVARIANT_TABLE } from "./fixtures/protect-p1-4-decision-table";

function stripMd(s: string): string {
  return s.replace(/`/g, "").replace(/^"|"$/g, "");
}

const PLAN_BASE = {
  url: "https://api.example/x",
  canonical_url: "https://api.example/x",
  not_in_catalog: false,
  recommendation: "WARN" as const,
  pay_original: true,
  pay_to: "0x1111111111111111111111111111111111111111",
  network: "eip155:8453",
  asset: null,
  last_delivered_price_usd: 1,
  suggested_max_usd: 1,
  input_shape_hash: null,
  alternatives: [],
  steps: ["legacy step"],
  signer: "caller" as const,
  sdk_call: "safePay('https://api.example/x', init, { account, maxUsd: 1 })",
  record_url: null,
  method_url: "https://vet402.com/observatory/methodology",
  as_of: new Date().toISOString(),
  rules_version: "2026-12-08.1",
};

function nextForKind(kind: string): NextActionV1Out {
  if (kind === "call_sdk_protect_pay") {
    return {
      action_kind: "call_sdk_protect_pay",
      mcp_tool: null,
      mcp_args: null,
      sdk_call: { package: "@vet402/sdk", method: "protect_pay", mode: "single-order" },
      protect_recommended: true,
      reason_code: "eligible",
    };
  }
  return {
    action_kind: kind as NextActionV1Out["action_kind"],
    mcp_tool: kind === "select_alternative" ? "find_x402_sellers" : kind === "call_mcp_tool" ? "safe_pay_plan" : null,
    mcp_args: kind === "select_alternative" ? { query: "weather" } : kind === "call_mcp_tool" ? { url: "https://api.example/x" } : null,
    sdk_call: null,
    protect_recommended: false,
    reason_code: "warn_unprotected",
  };
}

test("I01–I05: body pay_original and sdk_call match next_action for every action_kind", () => {
  process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED = "true";
  process.env.SAFE_PAY_PLAN_PROTECT_ENABLED = "true";
  for (const row of PROTECT_P14_INVARIANT_TABLE) {
    const kind = stripMd(row.action_kind);
    const out = funnelOnlySafePayPlanBody(PLAN_BASE, { next_action: nextForKind(kind) });
    assert.equal(out.pay_original, row.pay_original === "false" ? false : true, row.id);
    const expectedSdk = stripMd(row.body_sdk_call);
    if (expectedSdk === "null") assert.equal(out.sdk_call, null, row.id);
    else assert.equal(out.sdk_call, expectedSdk, row.id);
    const next = out.next_action!;
    if (kind === "abort" || kind === "select_alternative" || kind === "call_mcp_tool") {
      assert.equal(out.sdk_call, null, `${row.id}: body must not instruct pay on ${kind}`);
      assert.equal(out.pay_original, false, row.id);
    }
    if (kind === "call_standard_x402") {
      assert.equal(out.pay_original, true, row.id);
      assert.equal(out.sdk_call, null, `${row.id}: body sdk_call stays null on standard x402`);
      assert.deepEqual(out.steps, PLAN_BASE.steps, `${row.id}: standard x402 steps stay on the body`);
      assert.equal(
        out.steps.some((s) => /did not add a standard x402/i.test(s)),
        false,
        `${row.id}: body must keep the standard pay steps`,
      );
    }
    if (kind === "call_sdk_protect_pay") {
      assert.equal(next.action_kind, "call_sdk_protect_pay");
      assert.equal(out.sdk_call, "protect_pay");
      assert.equal(out.pay_original, false, row.id);
    }
  }
});