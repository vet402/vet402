// U7: pricing page digits match BILLING_PLANS enforcement helpers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";

import {
  BILLING_PLANS,
  sellerChangeAlertsLimitFor,
  webhookLimitFor,
  watchlistLimitFor,
  type BillingPlanId,
} from "@/lib/billing/plans";
import { webhookCreateLimitReached } from "@/lib/webhooks";
import { watchlistCreateLimitReached } from "@/lib/watchlist";

const PLAN_ORDER = ["free", "pro", "scale"] as const satisfies readonly BillingPlanId[];
const fmt = (n: number) => n.toLocaleString("en-US");

test("pricing table renders webhook, watchlist, and lookup limits from BILLING_PLANS", async () => {
  const { PricingSection } = await import("@/components/site/PricingSection");
  const sectionHtml = renderToStaticMarkup(PricingSection({ titleId: "u7-pricing" }));

  const { PricingPageDetails } = await import("@/components/site/PricingPageDetails");
  const detailsHtml = renderToStaticMarkup(PricingPageDetails());

  for (const id of PLAN_ORDER) {
    const webhook = fmt(webhookLimitFor(id));
    const watchlist = fmt(watchlistLimitFor(id));
    const sellerHosts = fmt(sellerChangeAlertsLimitFor(id));
    const lookups = fmt(BILLING_PLANS[id].monthlyLimit);
    assert.ok(sectionHtml.includes(webhook), `${id} webhook ${webhook} in PricingSection`);
    assert.ok(sectionHtml.includes(watchlist), `${id} watchlist ${watchlist} in PricingSection`);
    assert.ok(sectionHtml.includes(sellerHosts), `${id} seller host watches ${sellerHosts} in PricingSection`);
    assert.ok(sectionHtml.includes(lookups), `${id} lookups ${lookups} in PricingSection`);
    assert.ok(detailsHtml.includes(webhook), `${id} webhook in PricingPageDetails`);
    assert.ok(detailsHtml.includes(watchlist), `${id} watchlist in PricingPageDetails`);
  }
});

test("pricing table shows free 3 and Pro 50 seller host watches from billing constants", async () => {
  const { PricingSection } = await import("@/components/site/PricingSection");
  const html = renderToStaticMarkup(PricingSection({ titleId: "u7-pricing-seller-watch" }));
  assert.ok(html.includes(String(sellerChangeAlertsLimitFor("free"))), "free seller watch cap on pricing");
  assert.ok(html.includes(String(sellerChangeAlertsLimitFor("pro"))), "pro seller watch cap on pricing");
});

test("webhook create limits match plan caps", () => {
  assert.equal(webhookCreateLimitReached(0, "free"), false);
  assert.equal(webhookCreateLimitReached(1, "free"), true);

  assert.equal(webhookCreateLimitReached(webhookLimitFor("pro") - 1, "pro"), false);
  assert.equal(webhookCreateLimitReached(webhookLimitFor("pro"), "pro"), true);

  assert.equal(webhookCreateLimitReached(webhookLimitFor("scale") - 1, "scale"), false);
  assert.equal(webhookCreateLimitReached(webhookLimitFor("scale"), "scale"), true);
});

test("watchlist create limits match plan caps", () => {
  assert.equal(watchlistCreateLimitReached(10, "free"), true);
  assert.equal(watchlistCreateLimitReached(9, "free"), false);

  assert.equal(watchlistCreateLimitReached(watchlistLimitFor("pro"), "pro"), true);
  assert.equal(watchlistCreateLimitReached(watchlistLimitFor("pro") - 1, "pro"), false);

  assert.equal(watchlistCreateLimitReached(watchlistLimitFor("scale"), "scale"), true);
  assert.equal(watchlistCreateLimitReached(watchlistLimitFor("scale") - 1, "scale"), false);
});

test("keys over the plan cap can still list; only create checks the cap", () => {
  const webhooksSrc = readFileSync(join(process.cwd(), "src/lib/webhooks.ts"), "utf8");
  const watchlistSrc = readFileSync(join(process.cwd(), "src/lib/watchlist.ts"), "utf8");
  const listWebhookBlock = webhooksSrc.match(/export async function listWebhooks[\s\S]*?^}/m)?.[0] ?? "";
  const listWatchBlock = watchlistSrc.match(/export async function listWatchlist[\s\S]*?^}/m)?.[0] ?? "";
  assert.doesNotMatch(listWebhookBlock, /webhookCreateLimitReached/);
  assert.doesNotMatch(listWatchBlock, /watchlistCreateLimitReached/);
  assert.equal(webhookCreateLimitReached(99, "free"), true);
});

test("pricing surfaces omit unshipped features and the old shared-cap sentence", async () => {
  const { PricingSection } = await import("@/components/site/PricingSection");
  const { PricingPageDetails } = await import("@/components/site/PricingPageDetails");
  const html = renderToStaticMarkup(PricingSection({ titleId: "u7" })) + renderToStaticMarkup(PricingPageDetails());
  assert.doesNotMatch(html, /share the same per-key caps/i);
  assert.doesNotMatch(html, /Seller Watch|seller change|x402 overage|prepaid pack|Pack 5|Pack 20/i);
});
test("approved per-plan values (owner, 2026-11-29): prices unchanged, caps as decided", () => {
  const got = PLAN_ORDER.map((id) => {
    const p = BILLING_PLANS[id];
    return [id, p.monthlyUsd, p.monthlyLimit, p.webhookLimit, p.watchlistLimit, p.historyApi, p.sellerChangeAlertsLimit];
  });
  assert.deepEqual(got, [
    ["free", 0, 3_000, 1, 10, false, 3],
    ["pro", 49, 50_000, 5, 50, true, 50],
    // 2026-12-13 特命A: scale の売り手の変化の通知だけ 50→500（値段は不変）。
    ["scale", 199, 500_000, 25, 500, true, 500],
  ]);
});
