// 2026-12-08 SEO audit fixes: P1-4 (reputation canonical), P1-3 (blog vs /x402 intent), titles, P1-5 (zero
// settled purchases stay noindex and out of the sitemap), P2 (/x402 links to ways-to-check-a-seller).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { reputationCanonicalPath, reputationSellerPath } from "@/lib/sellers/reputation";
import { reputationSitemapHosts } from "@/lib/sitemap/dynamic";
import { selectIndexableSellerHosts, sellerIndexGateOf, sellerPageIndexable } from "@/lib/sellers/seller-index";
import { sellerLastBoughtHeadline, type SellerDetail } from "@/lib/sellers/board";
import { getPostBySlug } from "@/lib/blog";
import { FOR_TYPE_PAGES } from "@/lib/for-types/content";

const ROOT = join(import.meta.dirname, "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

test("P1-4: /x402/sellers/{host} canonical points at /sellers/{host} when that page renders", () => {
  const host = "agent-tools.jbarkules.workers.dev";
  assert.equal(reputationCanonicalPath(host, true), `/sellers/${host}`);
  assert.equal(reputationCanonicalPath(host, false), reputationSellerPath(host));
  const page = read("src/app/x402/sellers/[host]/page.tsx");
  const meta = page.slice(page.indexOf("export async function generateMetadata"), page.indexOf("export function ReputationSellerArticle"));
  assert.match(meta, /reputationCanonicalPath\(host, detail !== null\)/);
  assert.match(meta, /canonical: canonicalUrlFor\(canonicalPath\)/);
});

test("P1-4: no sitemap lists /x402/sellers/{host} for a host that has /sellers/{host}", () => {
  const board = ["a.example", "b.example"];
  assert.deepEqual(reputationSitemapHosts(["a.example", "b.example"], ["a.example", "b.example"], board), []);
  assert.deepEqual(reputationSitemapHosts(["a.example", "c.example"], ["a.example", "c.example"], board), ["c.example"]);
  for (const f of ["src/app/sitemap-reputation.xml/route.ts", "src/app/sitemap.ts"]) {
    const src = read(f);
    assert.match(src, /reputationSitemapHosts\(\s*reputation\w*,\s*indexable,\s*board\.sellers\.map\(\(s\) => s\.host\),?\s*\)/, f);
  }
});

test("P1-3: the blog post and /x402 carry different title and H1 intents", () => {
  const post = getPostBySlug("what-is-x402");
  assert.ok(post);
  assert.equal(post.seoTitle, "The history of HTTP 402, from RFC 2068 to x402");
  assert.equal(post.title, "HTTP 402 waited 28 years for a job");
  assert.doesNotMatch(post.title, /what is x402/i);
  assert.doesNotMatch(post.seoTitle ?? "", /what is x402/i);
  // The body states the RFC the title names.
  assert.match(post.body[0], /RFC 2068 in 1997/);
  assert.equal(post.leadLink?.href, "/x402");
  const x402 = read("src/app/x402/page.tsx");
  assert.match(x402, /title: "What is x402\? How it works, with live payment data"/);
  const blogPage = read("src/app/blog/[slug]/page.tsx");
  assert.ok(blogPage.indexOf("post.leadLink") < blogPage.indexOf("post.body.map"), "lead link renders before the body");
});

test("titles: /for/agent-developers names the task", () => {
  const p = FOR_TYPE_PAGES["agent-developers"];
  assert.equal(p.title, "Add x402 seller checks to your agent (SDK, MCP)");
  assert.equal(p.h1, "Check the seller before your agent pays");
});

test("titles: last bought is the newest settled purchase, not the newest attempt", () => {
  const row = (status: string, attemptedAt: string) => ({ facts: { status, attemptedAt } });
  const detail = {
    listings: [
      { latest: row("settle_failed", "2026-12-05T00:00:00Z"), earlier: [row("settled", "2026-12-01T00:00:00Z")], otherChain: null },
      { latest: row("settled", "2026-11-20T00:00:00Z"), earlier: [], otherChain: { status: "settled", attemptedAt: "2026-12-03T00:00:00Z" } },
    ],
  } as unknown as Pick<SellerDetail, "listings" | "cacheView">;
  assert.equal(sellerLastBoughtHeadline(detail).at, "2026-12-03T00:00:00Z");
  const none = { listings: [{ latest: row("not_bought", "2026-12-05T00:00:00Z"), earlier: [], otherChain: null }] } as unknown as Pick<
    SellerDetail,
    "listings" | "cacheView"
  >;
  assert.deepEqual(sellerLastBoughtHeadline(none), { at: null, chain: null });
  const page = read("src/app/sellers/[host]/page.tsx");
  assert.match(page, /sellerPageTitle\(host, boughtHeadForMeta\.at\)/);
});

test("P1-5: a host with zero settled purchases stays out; a host with one settled purchase stays in", () => {
  const delivered = new Set(["paid-delivered.example"]);
  const claimed = new Set(["claimed-unpaid.example", "claimed-paid.example"]);
  const settled = new Set(["paid-delivered.example", "claimed-paid.example"]);
  const board = ["paid-delivered.example", "claimed-unpaid.example", "claimed-paid.example", "quiet.example"];
  assert.deepEqual(selectIndexableSellerHosts(board, delivered, claimed, settled), ["claimed-paid.example", "paid-delivered.example"]);
  assert.equal(sellerPageIndexable(sellerIndexGateOf("claimed-unpaid.example", delivered, claimed, settled)), false);
  assert.equal(sellerPageIndexable(sellerIndexGateOf("claimed-paid.example", delivered, claimed, settled)), true);
  // The DB path always passes the settled set, read from x402_l1_purchases.status = 'settled'.
  const index = read("src/lib/sellers/seller-index.ts");
  const readFn = index.slice(index.indexOf("export async function readIndexableSellerHosts"), index.indexOf("async function collectIndexableSellerHosts"));
  assert.match(readFn, /readHostsWithSettledPurchase\(db\)/);
  assert.match(readFn, /selectIndexableSellerHosts\(boardHosts, deliveredHosts, claimedHosts, settledHosts\)/);
  const reader = read("src/lib/sellers/reader.ts");
  const fn = reader.slice(reader.indexOf("export async function readHostsWithSettledPurchase"));
  assert.match(fn.slice(0, 600), /pu\.status = 'settled'/);
  // /sellers/{host} noindex and sitemap-sellers.xml both read that same gated set.
  assert.match(read("src/app/sellers/[host]/page.tsx"), /noindex: !indexable/);
  assert.match(read("src/app/sitemap-sellers.xml/route.ts"), /getIndexableSellerHostsCached\(\)/);
});

test("P2: /x402 links to /x402/ways-to-check-a-seller", () => {
  assert.match(read("src/app/x402/page.tsx"), /href="\/x402\/ways-to-check-a-seller"/);
});

// 2026-12-08 audit round 2 N-9: a seller whose latest attempt was not on Base is not called "on Base".
test("seller heading drops 'on Base' when the latest attempt is on another chain", async () => {
  const { sellerHeading } = await import("@/components/site/sellers/SellersViews");
  assert.equal(
    sellerHeading("1gateway.dev", "2026-11-29T01:00:00Z", "Arbitrum One"),
    "1gateway.dev: x402 purchase results, last bought 2026-11-29 on Arbitrum One",
  );
  assert.equal(sellerHeading("a.example", "2026-11-29T01:00:00Z", "Base"), "a.example: x402 purchase results on Base, last bought 2026-11-29");
  assert.equal(sellerHeading("a.example", "2026-11-29T01:00:00Z"), "a.example: x402 purchase results");
});

// 2026-12-08 audit round 2 N-3: the page keeps the title's promise (SDK and MCP steps, 300+ words).
test("/for/agent-developers body covers the SDK and MCP paths it names in the title", () => {
  const page = FOR_TYPE_PAGES["agent-developers"];
  const text = [page.h1, page.lead, page.code, ...(page.sections ?? []).flatMap((s) => [s.heading, ...s.paragraphs, s.code?.code ?? ""])].join(" ");
  const words = text.split(/\s+/).filter(Boolean).length;
  assert.ok(words >= 300, `words ${words}`);
  assert.ok((text.match(/MCP/g) ?? []).length >= 2);
  assert.match(text, /https:\/\/vet402\.com\/mcp/);
  assert.match(text, /check_x402_seller/);
  assert.match(text, /vet402BeforePay/);
  assert.match(text, /UNKNOWN/);
  assert.doesNotMatch(text, /check returns the same JSON/);
  assert.doesNotMatch(text, /\bwe\b/i);
});

test("audit r2 C-1: the seller page band above the h1 names no chain, so it cannot contradict an Arbitrum One h1", () => {
  const src = readFileSync(join(ROOT, "src/components/site/sellers/SellersViews.tsx"), "utf8");
  assert.match(src, /<DocHead title="Seller: x402 purchase results"/);
  assert.doesNotMatch(src, /<DocHead title="Seller: purchase results on Base"/);
});
