import assert from "node:assert/strict";
import test from "node:test";
import { quotaExceededNextStep } from "@/lib/api/next-step";
import { BILLING_PLANS } from "@/lib/billing/plans";

test("429 next step unchanged when prepaid env is absent", () => {
  const prev5 = process.env.STRIPE_PRICE_PACK_5;
  const prev20 = process.env.STRIPE_PRICE_PACK_20;
  try {
    delete process.env.STRIPE_PRICE_PACK_5;
    delete process.env.STRIPE_PRICE_PACK_20;
    const step = quotaExceededNextStep(BILLING_PLANS.pro.monthlyLimit, "pro");
    assert.doesNotMatch(step.message, /Add lookups on Billing/);
    assert.match(step.message, /^Monthly quota of 50,000 lookups used\. Raise the plan on Billing/);
  } finally {
    if (prev5 === undefined) delete process.env.STRIPE_PRICE_PACK_5;
    else process.env.STRIPE_PRICE_PACK_5 = prev5;
    if (prev20 === undefined) delete process.env.STRIPE_PRICE_PACK_20;
    else process.env.STRIPE_PRICE_PACK_20 = prev20;
  }
});

test("429 next step mentions prepaid billing when packs are configured", () => {
  const prev5 = process.env.STRIPE_PRICE_PACK_5;
  const prev20 = process.env.STRIPE_PRICE_PACK_20;
  const prevKey = process.env.STRIPE_SECRET_KEY;
  try {
    process.env.STRIPE_PRICE_PACK_5 = "price_pack5_test";
    process.env.STRIPE_PRICE_PACK_20 = "price_pack20_test";
    process.env.STRIPE_SECRET_KEY = "sk_test_x";
    const step = quotaExceededNextStep(BILLING_PLANS.scale.monthlyLimit, "scale");
    assert.match(step.message, /Add lookups on Billing\.$/);
    assert.match(step.message, /^Monthly quota of 500,000 lookups used\. Wait for the reset/);
  } finally {
    if (prev5 === undefined) delete process.env.STRIPE_PRICE_PACK_5;
    else process.env.STRIPE_PRICE_PACK_5 = prev5;
    if (prev20 === undefined) delete process.env.STRIPE_PRICE_PACK_20;
    else process.env.STRIPE_PRICE_PACK_20 = prev20;
    if (prevKey === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = prevKey;
  }
});