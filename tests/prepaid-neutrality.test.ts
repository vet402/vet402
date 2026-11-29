import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

test("score and decision handlers do not branch on prepaid rate-limit source", () => {
  const paths = [
    "src/app/api/v1/resources/[resourceId]/decision/route.ts",
    "src/lib/scoring/engine.ts",
  ];
  for (const rel of paths) {
    const src = readFileSync(join(process.cwd(), rel), "utf8");
    assert.doesNotMatch(src, /source === "prepaid"|prepaidCreditId/);
  }
});

test("rate limit result only affects headers and refund routing", () => {
  const guard = readFileSync(join(process.cwd(), "src/lib/api/guard.ts"), "utf8");
  assert.match(guard, /refundRateLimit\(/);
  assert.match(guard, /quotaExceededNextStep/);
  assert.doesNotMatch(guard, /prepaidRemaining.*json/i);
});