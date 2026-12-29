// The short per-IP limits and the monthly quota use different words.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { dashboardErrorMessage } from "@/lib/dashboard/errors";
import { runSignup, SIGNUP_LIMIT } from "@/lib/dashboard/signup-core";

test("sign-up past the hourly limit answers rate_limited with the seconds to wait", async () => {
  const ip = "203.0.113.77";
  for (let i = 0; i < SIGNUP_LIMIT; i++) {
    const r = await runSignup({ email: "not-an-email" }, ip);
    assert.equal(r.ok === false && r.error, "invalid_request");
  }
  const over = await runSignup({ email: "not-an-email" }, ip);
  assert.ok(over.ok === false);
  assert.equal(over.error, "rate_limited");
  assert.equal(over.status, 429);
  assert.ok((over.retryAfter ?? 0) > 0 && (over.retryAfter ?? 0) <= 3600);
});

test("the short limit's sentence names no month and no paid plan, and the monthly one does", () => {
  const short = dashboardErrorMessage("rate_limited");
  assert.doesNotMatch(short, /month|billing|upgrade/i);
  assert.match(short, /within an hour/);
  assert.match(dashboardErrorMessage("rate_limit_exceeded"), /next month/);
});

test("no short per-IP limit on a sign-in, sign-up or list route uses the monthly word", () => {
  for (const p of [
    "src/lib/dashboard/signup-core.ts",
    "src/app/dashboard/login/actions.ts",
    "src/app/api/dashboard/session/route.ts",
    "src/app/api/dashboard/lists/route.ts",
    "src/lib/api/auth.ts",
  ]) {
    assert.doesNotMatch(readFileSync(p, "utf8"), /rate_limit_exceeded/, p);
  }
});

test("the skill files name both rails and the daily free count", () => {
  const skill = readFileSync("skills/pay-or-refuse/SKILL.md", "utf8");
  assert.match(skill, /Solana USDC over x402 v2 for a base58 payee/);
  assert.match(skill, /VOUCH_SOLANA_PAYER_SECRET_KEY/);
  assert.match(skill, /first 1,000 checks per IP each UTC day are free/);
  const runbook = readFileSync("SKILL.md", "utf8");
  assert.doesNotMatch(runbook, /Base mainnet only/);
  assert.match(runbook, /https:\/\/vet402\.com\/mcp/);
});

test("sign-in, sign-up and list routes answer 503 when the limit store cannot be read", () => {
  for (const p of [
    "src/lib/dashboard/signup-core.ts",
    "src/app/api/dashboard/session/route.ts",
    "src/app/api/dashboard/lists/route.ts",
  ]) {
    const src = readFileSync(p, "utf8");
    assert.match(src, /limited\.unavailable/, p);
    assert.match(src, /database_unavailable/, p);
    assert.match(src, /503/, p);
  }
});

test("the Japanese README limits the free count to the seller check", () => {
  const ja = readFileSync("docs/ja/README.md", "utf8");
  assert.match(ja, /鍵なしの売り手チェック（`GET \/api\/v1\/check`）は 1 IP・1 UTC 日に最初の 1,000 回が無料/);
  assert.match(ja, /`check_x402_seller` はこの数に入らない/);
});
