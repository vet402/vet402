import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  USDC_TERM_ACTIVE_DETAIL,
  checkoutPlanDecision,
  effectivePlanForKey,
} from "@/lib/billing/pro-usdc-plan";

const NOW = new Date("2026-12-11T00:00:00.000Z");

test("expired USDC pro is free and may start Stripe checkout", () => {
  const proUntil = new Date(NOW.getTime() - 1);
  assert.equal(
    effectivePlanForKey({ keyPlan: "pro", proUntil, stripeSubscriptionId: null, now: NOW }),
    "free",
  );
  const decision = checkoutPlanDecision({
    plan: "pro",
    want: "pro",
    stripeSubscriptionId: null,
    proUntil,
    now: NOW,
  });
  assert.deepEqual(decision, { ok: true });
  assert.deepEqual(
    checkoutPlanDecision({ plan: "pro", want: "scale", stripeSubscriptionId: null, proUntil, now: NOW }),
    { ok: true },
  );
});

test("pro_until equal to now may start Stripe; one millisecond later is refused", () => {
  const atEnd = checkoutPlanDecision({
    plan: "pro",
    want: "pro",
    stripeSubscriptionId: null,
    proUntil: NOW,
    now: NOW,
  });
  assert.deepEqual(atEnd, { ok: true });
  const still = checkoutPlanDecision({
    plan: "pro",
    want: "pro",
    stripeSubscriptionId: null,
    proUntil: new Date(NOW.getTime() + 1),
    now: NOW,
  });
  assert.equal(still.ok, false);
  if (!still.ok) {
    assert.equal(still.status, 409);
    assert.equal(still.error, "usdc_term_active");
    assert.match(still.detail, /charge you again/);
    assert.equal(still.detail, USDC_TERM_ACTIVE_DETAIL);
  }
});

test("in-term USDC pro is refused for Stripe pro and scale, with a reason", () => {
  const proUntil = new Date(NOW.getTime() + 86_400_000);
  for (const want of ["pro", "scale"] as const) {
    const decision = checkoutPlanDecision({
      plan: "pro",
      want,
      stripeSubscriptionId: null,
      proUntil,
      now: NOW,
    });
    assert.equal(decision.ok, false);
    if (!decision.ok) {
      assert.equal(decision.error, "usdc_term_active");
      assert.equal(decision.status, 409);
      assert.match(decision.detail, /still active/);
    }
  }
});

test("comped pro, stripe pro, and scale stay already_on_plan; a different stripe plan proceeds", () => {
  assert.deepEqual(
    checkoutPlanDecision({ plan: "pro", want: "pro", stripeSubscriptionId: null, proUntil: null, now: NOW }),
    { ok: false, status: 400, error: "already_on_plan" },
  );
  assert.deepEqual(
    checkoutPlanDecision({
      plan: "pro",
      want: "pro",
      stripeSubscriptionId: "sub_123",
      proUntil: new Date(NOW.getTime() - 1),
      now: NOW,
    }),
    { ok: false, status: 400, error: "already_on_plan" },
  );
  assert.deepEqual(
    checkoutPlanDecision({
      plan: "pro",
      want: "scale",
      stripeSubscriptionId: "sub_123",
      proUntil: new Date(NOW.getTime() - 1),
      now: NOW,
    }),
    { ok: true },
  );
  assert.deepEqual(
    checkoutPlanDecision({ plan: "scale", want: "scale", stripeSubscriptionId: null, proUntil: null, now: NOW }),
    { ok: false, status: 400, error: "already_on_plan" },
  );
});

test("checkout route uses the term decision and does not compare the stored plan", () => {
  // POST の中身は 2026-12-26 に checkout-handler.ts へ移した（route.ts は HTTP の口だけ）。両方を読む。
  const route = ["src/app/api/billing/checkout/route.ts", "src/lib/billing/checkout-handler.ts"]
    .map((p) => readFileSync(join(process.cwd(), p), "utf8"))
    .join("\n");
  assert.match(route, /checkoutPlanDecision/);
  assert.match(route, /effectivePlanForKey/);
  assert.doesNotMatch(route, /account\.plan === parsed\.data\.plan/);
  assert.match(route, /usdc_term_active/);
});
