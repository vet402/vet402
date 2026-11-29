import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { PREPAID_PACKS, packFromStripePriceId, prepaidConfigured } from "@/lib/billing/plans";

test("PREPAID_PACKS credits and validity match spec", () => {
  assert.equal(PREPAID_PACKS.pack5.usd, 5);
  assert.equal(PREPAID_PACKS.pack5.credits, 2_500);
  assert.equal(PREPAID_PACKS.pack20.usd, 20);
  assert.equal(PREPAID_PACKS.pack20.credits, 11_000);
  assert.equal(PREPAID_PACKS.pack5.validityDays, 180);
});

test("prepaidConfigured is false without pack price env", () => {
  const prev5 = process.env.STRIPE_PRICE_PACK_5;
  const prev20 = process.env.STRIPE_PRICE_PACK_20;
  const prevKey = process.env.STRIPE_SECRET_KEY;
  try {
    delete process.env.STRIPE_PRICE_PACK_5;
    delete process.env.STRIPE_PRICE_PACK_20;
    process.env.STRIPE_SECRET_KEY = "sk_test_x";
    assert.equal(prepaidConfigured(), false);
  } finally {
    if (prev5 === undefined) delete process.env.STRIPE_PRICE_PACK_5;
    else process.env.STRIPE_PRICE_PACK_5 = prev5;
    if (prev20 === undefined) delete process.env.STRIPE_PRICE_PACK_20;
    else process.env.STRIPE_PRICE_PACK_20 = prev20;
    if (prevKey === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = prevKey;
  }
});

test("packFromStripePriceId ignores forged metadata semantics", () => {
  process.env.STRIPE_PRICE_PACK_5 = "price_pack5_test";
  process.env.STRIPE_PRICE_PACK_20 = "price_pack20_test";
  assert.deepEqual(packFromStripePriceId("price_pack5_test"), {
    pack: "pack5",
    credits: 2_500,
    amountUsdCents: 500,
  });
  assert.equal(packFromStripePriceId("price_unknown"), null);
});

test("prepaid API returns prepaid_not_configured when packs are not configured", () => {
  const route = readFileSync(join(process.cwd(), "src/app/api/billing/prepaid/route.ts"), "utf8");
  assert.match(route, /prepaid_not_configured/);
  assert.match(route, /prepaidConfigured\(\)/);
});

test("payment checkout.session.completed branches before subscription mutation", () => {
  const src = readFileSync(join(process.cwd(), "src/app/api/billing/webhook/route.ts"), "utf8");
  const paymentBranch = src.indexOf('session.mode === "payment"');
  const subMutation = src.indexOf("setAccountStripeIds(accountId");
  assert.ok(paymentBranch >= 0);
  assert.ok(subMutation >= 0);
  assert.ok(paymentBranch < subMutation);
});

test("prepaid webhook resolves credits from line items not metadata pack", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/billing/prepaid-webhook.ts"), "utf8");
  assert.match(src, /listLineItems/);
  assert.match(src, /packFromStripePriceId/);
  assert.doesNotMatch(src, /metadata\?\.pack/);
});