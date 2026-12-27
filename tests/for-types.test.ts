// /for/* audience entry pages (U11, 2026-11-29).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import sitemap from "@/app/sitemap";
import { SITE_URL } from "@/lib/site-url";
import { FOR_TYPE_PAGES } from "@/lib/for-types/content";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const openapi = read("docs/openapi.yaml");

const FORBIDDEN_PUBLIC_ENGLISH = /\b(we|our|us)\b|—|–|;|\bcertified\b|\bguaranteed\b|\bsafe\b/i;

const PATHS = ["/for/agent-developers", "/for/wallets", "/for/operators"] as const;

test("each /for page has CodeBlock, Get API key to /signup, and no .rfc-doc", () => {
  for (const path of PATHS) {
    const slug = path.replace("/for/", "");
    const page = read(`src/app/for/${slug}/page.tsx`);
    const shared = read("src/components/for-types/ForAudiencePage.tsx");
    assert.match(shared, /CodeBlock/, path);
    assert.match(shared, /href="\/signup"/);
    assert.match(shared, /Get API key/);
    assert.ok(page.includes("ForAudiencePage"), path);
    assert.doesNotMatch(page + shared, /\.rfc-doc/, path);
  }
});

test("for page code samples use APIs listed in openapi.yaml", () => {
  const code = Object.values(FOR_TYPE_PAGES)
    .map((p) => p.code)
    .join("\n");
  assert.ok(openapi.includes("/api/v1/check:"));
  assert.ok(openapi.includes("/api/v1/delivery/sellers.json:"));
  if (code.includes("/api/v1/check")) assert.ok(openapi.includes("/api/v1/check:"));
  if (code.includes("/api/v1/delivery/sellers.json")) assert.ok(openapi.includes("/api/v1/delivery/sellers.json:"));
});

test("for page English avoids forbidden words", () => {
  const copy = Object.values(FOR_TYPE_PAGES).flatMap((p) => [
    p.title,
    p.description,
    p.h1,
    p.lead,
    p.codeLabel,
  ]);
  const english = [
    ...copy,
    "Keyed calls per month, webhook endpoints, watchlist targets and score history by plan are on the",
    "pricing page",
    "Get API key",
  ].join("\n");
  assert.doesNotMatch(english, FORBIDDEN_PUBLIC_ENGLISH);
});

test("sitemap lists all three /for routes", async () => {
  const urls = (await sitemap()).map((e) => e.url);
  for (const path of PATHS) {
    assert.ok(urls.includes(`${SITE_URL}${path}`), `sitemap missing ${path}`);
  }
});

test("home links to the three /for routes in one row under the hero", () => {
  const home = read("src/app/page.tsx");
  assert.match(home, /\/for\/agent-developers/);
  assert.match(home, /\/for\/wallets/);
  assert.match(home, /\/for\/operators/);
  assert.match(home, /Agent developers/);
  assert.match(home, /Wallets/);
  assert.match(home, /Operators/);
  const devFold = home.indexOf('summary>Integrations</summary>');
  const forLink = home.indexOf("/for/agent-developers");
  assert.ok(devFold > 0 && forLink > devFold, "for links live in Developer details Integrations");
  for (const href of ["/check", "/memo", "/erc-8004"]) {
    assert.match(home, new RegExp(href.replaceAll("/", "\\/")));
  }
});

test("wallets snippet is GET /api/v1/check and operators snippet is sellers.json", () => {
  assert.match(FOR_TYPE_PAGES.wallets.code, /\/api\/v1\/check/);
  assert.match(FOR_TYPE_PAGES.operators.code, /\/api\/v1\/delivery\/sellers\.json/);
});
test("the /for pointer to pricing names only rows the pricing table has", () => {
  const forSrc = readFileSync(join(process.cwd(), "src/components/for-types/ForAudiencePage.tsx"), "utf8");
  const pricing = readFileSync(join(process.cwd(), "src/components/site/PricingSection.tsx"), "utf8");
  assert.doesNotMatch(forSrc, /\b(speed|format|depth|volume)\b/i, "no plan attribute the pricing page does not list");
  for (const [said, row] of [
    ["Keyed calls per month", "Keyed calls / month"],
    ["webhook endpoints", "Webhook endpoints / key"],
    ["watchlist targets", "Watchlist targets / key"],
    ["score history", "Score history API"],
  ] as const) {
    assert.ok(forSrc.includes(said), `/for says ${said}`);
    assert.ok(pricing.includes(row), `pricing has the row ${row}`);
  }
});

test("wallets page shows the 1claw pay gate with check before the pay line", async () => {
  const { ONECLAW_GATE_SCRIPT, ONECLAW_PAY_DOCS_URL } = await import("@/lib/for-types/oneclaw-pay");
  const checkAt = ONECLAW_GATE_SCRIPT.indexOf("/api/v1/check?url=");
  const payAt = ONECLAW_GATE_SCRIPT.indexOf("1claw pay --agent");
  assert.ok(checkAt > 0 && payAt > checkAt, "check runs before 1claw pay");
  assert.match(ONECLAW_GATE_SCRIPT, /"\$REC" = "BLOCK"/);
  assert.match(ONECLAW_GATE_SCRIPT, /not_in_catalog/);
  assert.match(ONECLAW_GATE_SCRIPT, /\$\{ALLOW_UNVERIFIED:-0\}/);
  assert.match(ONECLAW_PAY_DOCS_URL, /^https:\/\/docs\.1claw\.co\//);
  const page = readFileSync("src/app/for/wallets/page.tsx", "utf8");
  assert.match(page, /<OneClawPaySection \/>/);
  const section = readFileSync("src/components/for-types/OneClawPaySection.tsx", "utf8");
  const prose = section.replace(/<code>.*?<\/code>/g, "").replace(/^\s*(import|\/\/).*$/gm, "");
  assert.doesNotMatch(prose, /\b(we|our|us)\b|—|–|\bcertified\b|\bguaranteed\b|\bsafe\b/i);
});
