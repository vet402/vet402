import { test } from "node:test";
import assert from "node:assert/strict";
import { effectivePlanForKey } from "@/lib/billing/pro-usdc-plan";
import { BILLING_PLANS, billingPlanIdFromAuth, historyApiAllowed, webhookLimitFor } from "@/lib/billing/plans";
import { getPlanLimit } from "@/lib/api/auth";
import { sellerChangeAlertsLimitFor } from "@/lib/billing/plans";
import { FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT } from "@/lib/billing/seller-watch-limits";
import { sellerChangeAlertCreateLimitReached } from "@/lib/watchlist";

const NOW = new Date("2026-12-11T00:00:00.000Z");

test("pro_until equal to now is free; one millisecond later is still pro", () => {
  const at = NOW;
  assert.equal(
    effectivePlanForKey({ keyPlan: "pro", proUntil: at, stripeSubscriptionId: null, now: at }),
    "free",
  );
  assert.equal(
    effectivePlanForKey({
      keyPlan: "pro",
      proUntil: new Date(at.getTime() + 1),
      stripeSubscriptionId: null,
      now: at,
    }),
    "pro",
  );
  assert.equal(
    effectivePlanForKey({
      keyPlan: "pro",
      proUntil: new Date(at.getTime() - 1),
      stripeSubscriptionId: null,
      now: at,
    }),
    "free",
  );
});

test("expired USDC pro is free at every plan gate; stripe, scale, and comped stay", () => {
  const expired = effectivePlanForKey({
    keyPlan: "pro",
    proUntil: NOW,
    stripeSubscriptionId: null,
    now: NOW,
  });
  assert.equal(expired, "free");
  const plan = billingPlanIdFromAuth(expired);
  assert.equal(getPlanLimit(plan), BILLING_PLANS.free.monthlyLimit);
  assert.equal(historyApiAllowed(plan), false);
  assert.equal(webhookLimitFor(plan), BILLING_PLANS.free.webhookLimit);
  assert.equal(sellerChangeAlertsLimitFor(plan), FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT);
  assert.equal(sellerChangeAlertCreateLimitReached(FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT, plan), true);

  assert.equal(
    effectivePlanForKey({ keyPlan: "pro", proUntil: NOW, stripeSubscriptionId: "sub_123", now: NOW }),
    "pro",
  );
  assert.equal(
    effectivePlanForKey({ keyPlan: "scale", proUntil: NOW, stripeSubscriptionId: null, now: NOW }),
    "scale",
  );
  assert.equal(
    effectivePlanForKey({ keyPlan: "pro", proUntil: null, stripeSubscriptionId: null, now: NOW }),
    "pro",
  );
  assert.equal(
    effectivePlanForKey({ keyPlan: "free", proUntil: new Date(NOW.getTime() + 86_400_000), stripeSubscriptionId: null, now: NOW }),
    "pro",
  );
});
