// 2026-12-02 q08: keep /sellers/{host} discoverable when LP cleanup drops home per-host links.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SellersIndexView } from "@/components/site/sellers/SellersViews";
import { buildSellerBoard } from "@/lib/sellers/board";
import {
  HOME_INDEXED_SELLERS_INLINE_LINKS,
  SELLERS_INDEX_INDEXABLE_INLINE_LINKS,
  SELLERS_INDEX_INDEXABLE_INLINE_LINKS_BEFORE_LP,
  indexableSellerHostsForSellersIntro,
} from "@/lib/sellers/seller-index";

const ROOT = join(import.meta.dirname, "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

test("indexable inline link budget: /sellers compensates for the old home host list", () => {
  assert.equal(HOME_INDEXED_SELLERS_INLINE_LINKS, 8);
  assert.equal(SELLERS_INDEX_INDEXABLE_INLINE_LINKS_BEFORE_LP, 12);
  assert.equal(SELLERS_INDEX_INDEXABLE_INLINE_LINKS, 20);
  const hosts = Array.from({ length: 25 }, (_, i) => `h${i}.example`);
  assert.equal(indexableSellerHostsForSellersIntro(hosts).length, 20);
});

test("/sellers index view uses the compensated intro slice", () => {
  const views = read("src/components/site/sellers/SellersViews.tsx");
  assert.match(views, /indexableSellerHostsForSellersIntro\(indexableHosts\)/);
  assert.doesNotMatch(views, /indexableHosts\.slice\(0,\s*12\)/);
});

test("sitemap and sellers page still share the indexable host source", () => {
  assert.match(read("src/app/sitemap-sellers.xml/route.ts"), /getIndexableSellerHostsCached/);
  assert.match(read("src/app/sellers/page.tsx"), /indexableHosts=/);
  const sitemap = read("src/app/sitemap.ts");
  assert.match(sitemap, /sellerIndexSitemapEntries/);
  assert.match(sitemap, /getIndexableSellerHostsCached/);
});

test("SellersIndexView prints up to 20 inline indexable host links", () => {
  const hosts = Array.from({ length: 22 }, (_, i) => ({ host: `ix${i}.example`, listings: 1 }));
  const board = buildSellerBoard(hosts, [], "2026-09-28T13:04:05.000Z");
  const html = renderToStaticMarkup(
    createElement(SellersIndexView, {
      board,
      page: 1,
      q: "",
      search: null,
      indexableHosts: hosts.map((h) => h.host),
    }),
  );
  const introEnd = html.indexOf('aria-label="Purchase results by chain"');
  assert.ok(introEnd > 0, "sellers index intro");
  const intro = html.slice(0, introEnd);
  const matches = [...intro.matchAll(/href="\/sellers\/ix\d+\.example"/g)];
  assert.equal(matches.length, SELLERS_INDEX_INDEXABLE_INLINE_LINKS);
});