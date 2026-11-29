import assert from "node:assert/strict";
import { test } from "node:test";
import { paidChangeNotifyEnabled } from "@/lib/observatory/paid-change-notify";
import { listWebhookEvents, isSellerChangeWebhookEvent } from "@/lib/webhooks";
import { PRO_PLANS } from "@/lib/billing/plans";

test("seller webhook events hidden when flag off", () => {
  const prev = process.env.PAID_CHANGE_NOTIFY;
  process.env.PAID_CHANGE_NOTIFY = "0";
  assert.equal(paidChangeNotifyEnabled(), false);
  const events = listWebhookEvents();
  assert.ok(!events.some((e) => isSellerChangeWebhookEvent(e)));
  process.env.PAID_CHANGE_NOTIFY = prev;
});

test("PRO_PLANS includes pro and scale only", () => {
  assert.ok(PRO_PLANS.has("pro"));
  assert.ok(PRO_PLANS.has("scale"));
  assert.equal((PRO_PLANS as Set<string>).has("free"), false);
});