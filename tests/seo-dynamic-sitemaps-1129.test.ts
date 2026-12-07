import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { GET as getChainsSitemap } from "@/app/sitemap-chains.xml/route";
import { GET as getReputationSitemap } from "@/app/sitemap-reputation.xml/route";
import { reputationSitemapHosts, urlsetXml, withReadLimit, DYNAMIC_SITEMAP_READ_MS } from "@/lib/sitemap/dynamic";
import { SITE_URL } from "@/lib/site-url";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

test("reputation sitemap keeps only hosts that also pass the I4 gate", () => {
  assert.deepEqual(
    reputationSitemapHosts(["b.example", "a.example", "gone.example", "a.example", "../bad"], ["a.example", "b.example", "../bad"], []),
    ["a.example", "b.example"],
  );
  assert.deepEqual(reputationSitemapHosts(["a.example"], [], []), []);
  // 2026-12-08 P1-4: a host with /sellers/{host} (seller board host) has its canonical there and stays out.
  assert.deepEqual(reputationSitemapHosts(["a.example", "b.example"], ["a.example", "b.example"], ["a.example"]), ["b.example"]);
});

test("both routes are rendered per request and answer 503 when a read fails", () => {
  for (const f of ["src/app/sitemap-chains.xml/route.ts", "src/app/sitemap-reputation.xml/route.ts"]) {
    const src = read(f);
    assert.match(src, /export const dynamic = "force-dynamic";/, f);
    assert.match(src, /withReadLimit\(/, f);
    assert.match(src, /sitemapUnavailable\(/, f);
    assert.match(src, /logServerErrorSafe\(/, f);
  }
  assert.match(read("src/app/sitemap-chains.xml/route.ts"), /roster\.rows\.length > 0/);
  assert.match(read("src/app/sitemap-reputation.xml/route.ts"), /getIndexableSellerHostsCached/);
  assert.ok(DYNAMIC_SITEMAP_READ_MS < 30_000);
});

test("urlset escapes locations and omits an empty lastmod", () => {
  const xml = urlsetXml([{ loc: `${SITE_URL}/x?a=1&b=2`, lastmod: null, changefreq: "daily", priority: 0.5 }]);
  assert.match(xml, /<loc>https:\/\/[^<]+\/x\?a=1&amp;b=2<\/loc>/);
  assert.doesNotMatch(xml, /<lastmod>/);
});

test("withReadLimit rejects a read that runs past the limit", async () => {
  await assert.rejects(withReadLimit(new Promise(() => {}), "slow", 10), /slow read timeout/);
  assert.equal(await withReadLimit(Promise.resolve(3), "fast", 10), 3);
});

test("GET without a database answers a urlset or a 503, never a 500", async () => {
  for (const get of [getChainsSitemap, getReputationSitemap]) {
    const res = await get();
    assert.ok(res.status === 200 || res.status === 503, String(res.status));
    if (res.status === 200) {
      const body = await res.text();
      assert.match(body, /^<\?xml/);
      assert.equal(String((body.match(/<loc>/g) ?? []).length), res.headers.get("x-vet402-rows"));
    }
  }
});

test("a failed seller board read is not cached as an empty roster", () => {
  const src = read("src/lib/sellers/chain-roster.ts");
  const fn = src.slice(src.indexOf("async function collectChainSellerRoster"));
  const body = fn.slice(0, fn.indexOf("\n}\n"));
  assert.match(body, /\(await getSellerBoardCached\(\)\)\.sellers/);
  assert.doesNotMatch(body, /\.catch\(/);
});
