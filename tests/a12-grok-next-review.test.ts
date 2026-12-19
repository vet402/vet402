// Repro inputs from ~/Takeshi_Automation/output/1219/reviews/a12_grok_next.out
// (canonical body: last VERDICT block removed).
// Run: env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/a12-grok-next-review.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { integrity13Active } from "@/lib/integrity/integrity-copy";
import { METHOD_LIMIT_TEXT_1_3, METHOD_LIMIT_TEXT_LEGACY, methodLimitText } from "@/lib/decision/rules-text";
import { hasSignableNativeArcAccept } from "@/lib/observatory/x402-payer";

const BEFORE = new Date("2026-12-04T23:59:59.000Z");
const AFTER = new Date("2026-12-05T00:00:00.000Z");

test("hasSignableNativeArcAccept is exported from x402-payer and precheck module loads", async () => {
  assert.equal(hasSignableNativeArcAccept([{ scheme: "exact", network: "arc-testnet", asset: "0x1" }]), false);
  const precheck = await import("@/lib/observatory/l1/precheck");
  assert.equal(typeof precheck.precheckPurchaseAccept, "function");
});

test("methodLimitText uses the same Integrity 1.3 gate as integrity13Active", () => {
  for (const at of [BEFORE, AFTER]) {
    const active = integrity13Active(at);
    assert.equal(methodLimitText(at) === METHOD_LIMIT_TEXT_1_3, active);
    assert.equal(methodLimitText(at) === METHOD_LIMIT_TEXT_LEGACY, !active);
  }
});

test("spec v2.2 accept gates are not wired into MCP pay_if_trusted on this audit branch", () => {
  const pay = readFileSync("packages/mcp-server/src/pay-if-trusted.ts", "utf8");
  assert.equal(pay.includes("effective_max_payer_share"), false);
  assert.equal(pay.includes("PROTECT_RANKING_BLEND_ENABLED"), false);
  const runner = readFileSync("src/lib/observatory/l1-runner.ts", "utf8");
  assert.equal(runner.includes("PROTECT_RANKING_BLEND_ENABLED"), false);
});

test("L1 characterization fixtures are refresh-only (not an origin/main diff gate)", () => {
  const src = readFileSync("tests/l1-runner-characterization.test.ts", "utf8");
  assert.match(src, /L1_CHARACTERIZATION_REFRESH/);
});