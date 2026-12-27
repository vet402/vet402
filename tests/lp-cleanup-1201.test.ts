// 2026-12-01: home LP lower sections (heading + one sentence + CTA, no host dump).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

const FORBIDDEN_PUBLIC_ENGLISH = /\b(we|our|us)\b|—|–|;/;

test("home lower sections: headings, body copy, and clear CTAs", () => {
  const page = read("src/app/page.tsx");
  assert.match(page, /id="lp-get-started"/);
  assert.match(page, /id="home-pricing"/);
  assert.match(page, /href: "\/erc-8004"/);
  assert.match(page, /target: "connect_agent"/);
  const pricing = page.slice(page.indexOf('id="home-pricing"'), page.indexOf("</section>", page.indexOf('id="home-pricing"')));
  assert.match(pricing, /href="\/pricing"/);
  assert.match(pricing, /BILLING_PLANS\[p\.id\]\.monthlyLimit/);
  assert.match(page, /vet402 buys first/);
});

test("home lower public English in FAQ folds avoids we, em dash, and semicolon", () => {
  const page = read("src/app/page.tsx");
  const tail = page.slice(page.indexOf("HOME_FAQ.map"));
  const userFacing = [...tail.matchAll(/>\s*([^<{][^<{\n]{8,})</g)].map((m) => m[1].trim());
  const bad = userFacing.filter((s) => FORBIDDEN_PUBLIC_ENGLISH.test(s));
  assert.deepEqual(bad, []);
});

test("seller SEO: indexable hosts stay in sitemap-sellers.xml, not on the home host list", () => {
  const route = read("src/app/sitemap-sellers.xml/route.ts");
  assert.match(route, /getIndexableSellerHostsCached/);
  assert.doesNotMatch(read("src/app/page.tsx"), /HomeIndexedSellers/);
  assert.match(read("src/app/sellers/page.tsx"), /indexableHosts=/);
});