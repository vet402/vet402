// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-p1-3-protect-unavailable.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { protectUnavailableBody } from "@/lib/protect/protect-unavailable";

const saved: Record<string, string | undefined> = {};

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const k of Object.keys(saved)) delete saved[k];
});

function setEnv(key: string, value: string | undefined) {
  if (!(key in saved)) saved[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

const REASONS = [
  "session_uneconomic",
  "bridge_unavailable",
  "seller_not_registered",
  "warn_unprotected",
  "score_blocked",
  "below_single_min",
  "above_lite_max",
  "amount_unknown",
  "amount_unverified",
  "recommendation_unavailable",
  "not_in_catalog",
] as const;

for (const reason of REASONS) {
  test(`protectUnavailableBody(${reason})`, () => {
    const b = protectUnavailableBody(reason);
    assert.equal(b.reason_code, reason);
    if (
      reason === "session_uneconomic" ||
      reason === "bridge_unavailable" ||
      reason === "amount_unknown" ||
      reason === "amount_unverified" ||
      reason === "recommendation_unavailable"
    ) {
      assert.equal(b.retryable, true);
      assert.equal(b.retry_after_seconds, 30);
    } else {
      assert.equal(b.retryable, false);
      assert.equal(b.retry_after_seconds, null);
    }
  });
}

test("protect-eligibility route returns 404 when SAFE_PAY_PLAN_PROTECT_ENABLED is off", async () => {
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", undefined);
  const { POST } = await import("@/app/api/v1/safe-pay/protect-eligibility/route");
  const req = new NextRequest("http://localhost/api/v1/safe-pay/protect-eligibility", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: "https://api.exa.ai/search", protect_mode: "require" }),
  });
  const res = await POST(req);
  assert.equal(res.status, 404);
});