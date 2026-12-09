// 2026-12-01: home LP lower sections (heading + one sentence + CTA, no host dump).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

const FORBIDDEN_PUBLIC_ENGLISH = /\b(we|our|us)\b|—|–|;/;

test("home indexed sellers: count and /sellers only (no per-host links)", () => {
  const src = read("src/components/site/home/HomeIndexedSellers.tsx");
  assert.doesNotMatch(src, /sellerPath/);
  assert.doesNotMatch(src, /shown\.map/);
  assert.match(src, /href="\/sellers"/);
  assert.match(src, /hosts\.length/);
});

test("home lower sections: headings, body copy, and clear CTAs", () => {
  const page = read("src/app/page.tsx");
  assert.match(page, /id="lp-erc8004"/);
  assert.match(page, /href="\/erc-8004" className=\{s\.inlineLink\}/);
  assert.match(page, /ERC-8004 reputation feedback from x402 payments/);
  assert.doesNotMatch(page, /See the ERC-8004 overview/);
  // 2026-12-09 redesign: the two "Use vet402" cards became the hero button and the pricing badge link.
  assert.match(page, /target: "connect_agent"/);
  assert.match(page, /target: "record_badge"/);
  const pricing = page.slice(page.indexOf('id="home-pricing"'), page.indexOf("</section>", page.indexOf('id="home-pricing"')));
  assert.doesNotMatch(pricing, /href="\/pricing" className=\{s\.inlineLink\}/);
  assert.match(pricing, /href="\/pricing" className=\{s\.btn\}/);
  assert.match(pricing, /BILLING_PLANS\.free\.monthlyLimit/);
});

test("home lower public English in new strings avoids we, em dash, and semicolon", () => {
  const indexed = read("src/components/site/home/HomeIndexedSellers.tsx");
  const userFacing = [
    ...indexed.matchAll(/>\s*([^<{][^<{\n]{8,})</g),
    ...indexed.matchAll(/title: "([^"]+)"/g),
  ].map((m) => m[1].trim());
  const pageTail = read("src/app/page.tsx").slice(read("src/app/page.tsx").indexOf("USE_VET402_CARDS"));
  for (const m of pageTail.matchAll(/(?:title|sentence|linkLabel): "([^"]+)"/g)) {
    userFacing.push(m[1]);
  }
  for (const m of pageTail.matchAll(/>\s*([A-Za-z][^<{\n]{8,})</g)) {
    const t = m[1].trim();
    if (t.startsWith("ERC-8004") || t.startsWith("Browse") || t.startsWith("See pricing")) userFacing.push(t);
  }
  const bad = userFacing.filter((s) => FORBIDDEN_PUBLIC_ENGLISH.test(s));
  assert.deepEqual(bad, []);
});

test("seller SEO: indexable hosts stay in sitemap-sellers.xml, not on the home host list", () => {
  const route = read("src/app/sitemap-sellers.xml/route.ts");
  assert.match(route, /getIndexableSellerHostsCached/);
  assert.match(read("src/app/page.tsx"), /HomeIndexedSellers/);
  assert.match(read("src/app/sellers/page.tsx"), /indexableHosts=/);
});