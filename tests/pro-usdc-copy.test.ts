// The public Pro USDC sentence matches docs/openapi.yaml buyProWithUsdc.
// Amount, network, and days are not typed a second time in the sentence.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";

import {
  PRO_USDC_NETWORK,
  PRO_USDC_PATH,
  PRO_USDC_PERIOD_DAYS,
  PRO_USDC_PRICE_ATOMIC,
} from "@/lib/billing/pro-usdc-plan";
import { PRO_USDC_DOCS_HREF, PRO_USDC_SCHEME, proUsdcOfferSentence, proUsdcWholeUnits } from "@/lib/billing/pro-usdc-copy";
import { apiDocEndpoints, apiEndpointId } from "@/lib/docs/api-endpoints-data";
import { chainLabel } from "@/lib/observatory/chains";
import { x402WellKnownDocument } from "@/lib/x402/well-known";

const ROOT = join(__dirname, "..");
const openapi = readFileSync(join(ROOT, "docs/openapi.yaml"), "utf8");

function buyProBlock(): string {
  const start = openapi.indexOf("  /api/v1/billing/pro/usdc:");
  const end = openapi.indexOf("\ncomponents:", start);
  assert.ok(start >= 0 && end > start, "buyProWithUsdc block missing from openapi");
  return openapi.slice(start, end);
}

test("pro USDC public sentence uses the openapi amount, network, days, and scheme", () => {
  const block = buyProBlock();
  assert.match(block, /operationId: buyProWithUsdc/);
  const summary = block.match(/summary: Buy (\d+) days of Pro with one USDC payment on ([A-Za-z]+)/);
  assert.ok(summary, "openapi summary does not name days and chain");
  const amount = block.match(/amount `(\d+)` \((\d+) USDC\)/);
  assert.ok(amount, "openapi description does not name the atomic amount and whole USDC");
  assert.match(block, /scheme `exact`/);
  assert.ok(block.includes(`\`${PRO_USDC_NETWORK}\``), "openapi omits the Pro USDC network");

  assert.equal(PRO_USDC_PRICE_ATOMIC, amount[1]);
  assert.equal(proUsdcWholeUnits(), amount[2]);
  assert.equal(String(PRO_USDC_PERIOD_DAYS), summary[1]);
  assert.equal(chainLabel(PRO_USDC_NETWORK), summary[2]);
  assert.equal(PRO_USDC_SCHEME, "exact");
  assert.equal(PRO_USDC_PATH, "/api/v1/billing/pro/usdc");

  const sentence = proUsdcOfferSentence();
  assert.equal(
    sentence,
    `Or pay ${amount[2]} USDC on ${summary[2]} for ${summary[1]} days of Pro, no card and no renewal: POST ${PRO_USDC_PATH} with your API key (x402, exact).`,
  );
  const card = apiDocEndpoints(new Date("2026-12-11T00:00:00Z")).find(
    (ep) => ep.method === "POST" && ep.path === PRO_USDC_PATH,
  );
  assert.ok(card, "docs endpoint list omits buyProWithUsdc");
  assert.equal(PRO_USDC_DOCS_HREF, `/docs/api#${apiEndpointId(card)}`);
});

test("pricing and llms.txt carry the sentence and the docs link", async () => {
  const sentence = proUsdcOfferSentence();
  const { PricingSection } = await import("@/components/site/PricingSection");
  const { ProUsdcOffer } = await import("@/components/site/ProUsdcOffer");
  const pricing = renderToStaticMarkup(PricingSection({ titleId: "pro-usdc-copy" }));
  const offer = renderToStaticMarkup(ProUsdcOffer({}));
  const llms = readFileSync(join(ROOT, "public/llms.txt"), "utf8");

  assert.ok(pricing.includes(sentence), "PricingSection omits the USDC sentence");
  assert.ok(pricing.includes(PRO_USDC_DOCS_HREF), "PricingSection omits the docs link");
  assert.ok(offer.includes(sentence));
  assert.ok(offer.includes(`href="${PRO_USDC_DOCS_HREF}"`));
  assert.ok(llms.includes(sentence), "llms.txt omits the USDC sentence");
  assert.ok(llms.includes(`https://vet402.com${PRO_USDC_DOCS_HREF}`), "llms.txt omits the docs link");
});

test("pricing shows the keyless Pro purchase first, with a docs link that exists", async () => {
  const { PRO_KEYLESS_DOCS_HREF, proKeylessOfferSentence } = await import("@/lib/billing/pro-usdc-copy");
  const { PricingSection } = await import("@/components/site/PricingSection");
  const pricing = renderToStaticMarkup(PricingSection({ titleId: "pro-keyless-copy" }));
  const keyless = proKeylessOfferSentence();
  assert.ok(pricing.includes(keyless), "PricingSection omits the keyless sentence");
  assert.ok(pricing.indexOf(keyless) < pricing.indexOf(proUsdcOfferSentence()), "keyless line should come first");
  assert.ok(pricing.includes(`href="${PRO_KEYLESS_DOCS_HREF}"`));
  const card = apiDocEndpoints(new Date("2026-12-12T00:00:00Z")).find((e) => e.method === "POST" && e.path === "/api/v1/billing/pro/keyless");
  assert.ok(card, "docs endpoint list omits the keyless purchase");
  assert.equal(PRO_KEYLESS_DOCS_HREF, `/docs/api#${apiEndpointId(card)}`);
  assert.doesNotMatch(keyless, /\b(we|our|us)\b/i);
});

test("the key-bound Pro purchase stays off /.well-known/x402", () => {
  const body = JSON.stringify(x402WellKnownDocument());
  assert.equal(body.includes(PRO_USDC_PATH), false);
  assert.equal(body.includes("buyProWithUsdc"), false);
});
