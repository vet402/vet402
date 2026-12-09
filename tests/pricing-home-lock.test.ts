// Wave 1 §3.9: lock home pricing copy and the PricingSection table to BILLING_PLANS.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { BILLING_PLANS, sellerChangeAlertsLimitFor, webhookLimitFor, watchlistLimitFor } from "@/lib/billing/plans";
import { getPlanLimit } from "@/lib/api/auth";

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

const FORBIDDEN_PUBLIC_ENGLISH = /\b(we|our|us)\b|—|–|;/;

const PLAN_ORDER = ["free", "pro", "scale"] as const;
const fmt = (n: number) => n.toLocaleString("en-US");

const EXPECTED_PLANS = [
  { key: "free" as const, name: "Free", priceLabel: "$0", monthlyUsd: 0, monthlyLimit: 3_000 },
  { key: "pro" as const, name: "Pro", priceLabel: "$49/mo", monthlyUsd: 49, monthlyLimit: 50_000 },
  { key: "scale" as const, name: "Scale", priceLabel: "$199/mo", monthlyUsd: 199, monthlyLimit: 500_000 },
];

const FORBIDDEN_TABLE_MARKETING = /priority support|SLA|highest rate limit|dedicated/i;

function assertHomePricingTable(html: string): void {
  const thead = html.match(/<thead>([\s\S]*?)<\/thead>/)?.[1] ?? "";
  for (const label of ["Free", "Pro", "Scale"]) {
    assert.match(thead, new RegExp(`>${label}<`));
  }

  const tbody = html.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1] ?? "";
  const rows = [...tbody.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map((m) => m[1]);
  if (rows.length !== 7) {
    throw new Error(`expected 7 pricing rows, got ${rows.length}`);
  }

  const parsed = rows.map((row) => {
    const cells = [...row.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((m) =>
      m[1].replace(/<[^>]+>/g, "").trim(),
    );
    return cells;
  });

  const priceRow = parsed.find((r) => r[0].startsWith("Price"));
  assert.ok(priceRow, "Price row missing");
  const prices = priceRow.slice(1).join(",");
  if (prices !== "$0,$49/mo,$199/mo") {
    throw new Error(`unexpected price labels: ${prices}`);
  }

  const lookupRow = parsed.find((r) => r[0].startsWith("Score lookups"));
  assert.ok(lookupRow, "Score lookups row missing");
  const expectedLimits = PLAN_ORDER.map((id) => fmt(getPlanLimit(id)));
  const lookupCells = lookupRow.slice(1).join(",");
  if (lookupCells !== expectedLimits.join(",")) {
    throw new Error(`unexpected lookup limits: ${lookupCells}`);
  }

  const webhookRow = parsed.find((r) => r[0].startsWith("Webhook endpoints"));
  assert.ok(webhookRow, "Webhook row missing");
  const expectedWebhooks = PLAN_ORDER.map((id) => fmt(webhookLimitFor(id))).join(",");
  if (webhookRow.slice(1).join(",") !== expectedWebhooks) {
    throw new Error(`unexpected webhook limits in Webhook row`);
  }

  const watchRow = parsed.find((r) => r[0].startsWith("Watchlist targets"));
  assert.ok(watchRow, "Watchlist row missing");
  const expectedWatch = PLAN_ORDER.map((id) => fmt(watchlistLimitFor(id))).join(",");
  if (watchRow.slice(1).join(",") !== expectedWatch) {
    throw new Error(`unexpected watchlist limits in Watchlist row`);
  }

  const sellerWatchRow = parsed.find((r) => r[0].startsWith("Seller host watches"));
  assert.ok(sellerWatchRow, "Seller host watches row missing");
  const expectedSellerWatch = PLAN_ORDER.map((id) => fmt(sellerChangeAlertsLimitFor(id))).join(",");
  if (sellerWatchRow.slice(1).join(",") !== expectedSellerWatch) {
    throw new Error(`unexpected seller host watch limits in Seller host watches row`);
  }

  for (const id of PLAN_ORDER) {
    assert.equal(BILLING_PLANS[id].monthlyLimit, getPlanLimit(id), `${id} limit must match getPlanLimit`);
  }

  const tableEnglish = parsed.flat().join(" ");
  if (FORBIDDEN_TABLE_MARKETING.test(tableEnglish)) {
    throw new Error("forbidden marketing copy in pricing table");
  }
  if (FORBIDDEN_PUBLIC_ENGLISH.test(tableEnglish)) {
    throw new Error("forbidden public English in pricing table");
  }
}

function assertHomeHeroPricingCopy(pageSource: string): void {
  assert.match(
    pageSource,
    /Start free with \{BILLING_PLANS\.free\.monthlyLimit\.toLocaleString\("en-US"\)\} score lookups a month\./,
  );
  assert.doesNotMatch(pageSource, /Pro is \$\{BILLING_PLANS\.pro\.monthlyUsd\} a month/);
  assert.doesNotMatch(pageSource, /Scale is \$\{BILLING_PLANS\.scale\.monthlyUsd\} a month/);
  const freeLine = `Start free with ${BILLING_PLANS.free.monthlyLimit.toLocaleString("en-US")} score lookups a month.`;
  if (freeLine !== "Start free with 3,000 score lookups a month.") {
    throw new Error(`unexpected hero free line: ${freeLine}`);
  }
  const heroStart = pageSource.indexOf('className={s.heroText}');
  const heroEnd = pageSource.indexOf("</section>", heroStart);
  const hero = pageSource.slice(heroStart, heroEnd > 0 ? heroEnd : heroStart + 1200);
  assert.doesNotMatch(hero, /\$49|\$199|monthlyUsd|<PricingSection/);
}

function assertHomePaidPricesOnlyInPricingSection(pageSource: string): void {
  assert.doesNotMatch(pageSource, /<PricingSection/);
  assert.match(pageSource, /href="\/pricing"/);
  const beforePricingSection = pageSource.indexOf('id="home-pricing"');
  const above = beforePricingSection >= 0 ? pageSource.slice(0, beforePricingSection) : pageSource;
  assert.doesNotMatch(above, /\$\{BILLING_PLANS\.pro\.monthlyUsd\}/);
  assert.doesNotMatch(above, /\$\{BILLING_PLANS\.scale\.monthlyUsd\}/);
}

function assertHomeJsonLdOfferPrices(pageSource: string): void {
  assert.match(pageSource, new RegExp(`price: "${BILLING_PLANS.pro.monthlyUsd}"`));
  assert.match(pageSource, new RegExp(`price: "${BILLING_PLANS.scale.monthlyUsd}"`));
  if (String(BILLING_PLANS.pro.monthlyUsd) !== "49") {
    throw new Error("pro monthlyUsd must be 49");
  }
  if (String(BILLING_PLANS.scale.monthlyUsd) !== "199") {
    throw new Error("scale monthlyUsd must be 199");
  }
}

test("[guard] BILLING_PLANS names, labels, and limits", () => {
  for (const row of EXPECTED_PLANS) {
    const plan = BILLING_PLANS[row.key];
    assert.equal(plan.name, row.name);
    assert.equal(plan.priceLabel, row.priceLabel);
    assert.equal(plan.monthlyUsd, row.monthlyUsd);
    assert.equal(plan.monthlyLimit, row.monthlyLimit);
  }
});

test("[guard] home hero pricing strings in page.tsx and composed English", () => {
  const page = read("src/app/page.tsx");
  assertHomeHeroPricingCopy(page);
  assertHomePaidPricesOnlyInPricingSection(page);
});

test("[guard] JSON-LD offer prices match monthlyUsd", () => {
  assertHomeJsonLdOfferPrices(read("src/app/page.tsx"));
});

test("[guard] home links to /pricing instead of embedding PricingSection", () => {
  const page = read("src/app/page.tsx");
  assert.doesNotMatch(page, /<PricingSection/);
  assert.match(page, /See pricing/);
});

test("[guard] PricingSection table rows and headers on /pricing", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { PricingSection } = await import("@/components/site/PricingSection");
  const html = renderToStaticMarkup(PricingSection({ titleId: "pricing-title" }));
  assertHomePricingTable(html);
});

test("[guard] home PricingSection render shows prices and quotas with Stripe off", async () => {
  const priorStripe = process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_SECRET_KEY;
  try {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { PricingSection } = await import("@/components/site/PricingSection");
    const html = renderToStaticMarkup(PricingSection({ titleId: "home-pricing" }));
    for (const token of ["$49/mo", "$199/mo", "3,000"]) {
      assert.ok(html.includes(token), `expected ${token} in pricing render`);
    }
    assertHomePricingTable(html);
  } finally {
    if (priorStripe !== undefined) {
      process.env.STRIPE_SECRET_KEY = priorStripe;
    } else {
      delete process.env.STRIPE_SECRET_KEY;
    }
  }
});

test("[guard] mutated pricing table html fails assertHomePricingTable", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { PricingSection } = await import("@/components/site/PricingSection");
  const html = renderToStaticMarkup(PricingSection({ titleId: "home-pricing" }));

  assert.throws(() => assertHomePricingTable(html.replace("$49/mo", "$59/mo")), /unexpected price labels/);
  assert.throws(() => assertHomePricingTable(html.replace("50,000", "60,000")), /Score lookups|lookup/);
  const tbody = html.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1] ?? "";
  const oneRowRemoved = html.replace(tbody, tbody.replace(/<tr>[\s\S]*?<\/tr>/, ""));
  assert.throws(() => assertHomePricingTable(oneRowRemoved), /expected 7 pricing rows/);

  const webhookRowHtml = html.match(/<tr>[\s\S]*?Webhook endpoints[\s\S]*?<\/tr>/)?.[0] ?? "";
  const poisonedWebhook = html.replace(
    webhookRowHtml,
    webhookRowHtml.replace(`>${fmt(BILLING_PLANS.pro.webhookLimit)}<`, ">999<"),
  );
  assert.throws(() => assertHomePricingTable(poisonedWebhook), /unexpected webhook limits/);
});

test("[guard] mutated page.tsx fails hero and JSON-LD guards", () => {
  const page = read("src/app/page.tsx");
  const withHeroPaid = page.replace(
    "Start free with",
    "Pro is ${BILLING_PLANS.pro.monthlyUsd} a month. Start free with",
  );
  assert.throws(() => assertHomeHeroPricingCopy(withHeroPaid));
  assert.throws(() => assertHomeJsonLdOfferPrices(page.replace('price: "49"', 'price: "59"')));
});