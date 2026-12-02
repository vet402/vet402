import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pageMetadata } from "@/lib/seo";
import { SITE_URL } from "@/lib/site-url";
import {
  buildSellerOgCopy,
  SELLER_OG_GENERIC_TITLE,
  sellerOgVisibleText,
} from "@/lib/og/seller-og";
import { renderReceiptBadgeSvg, endpointReceiptBadge } from "@/lib/badge/receipt-badge";
import { renderBadgeSvg, resolveBadgeState } from "@/lib/badge/trust-badge";
import { getAllPosts } from "@/lib/blog";
import { HOME_OG_DESCRIPTION, HOME_OG_TITLE } from "@/lib/og/home-copy";
import { FAQ_OG_DESCRIPTION, FAQ_OG_TITLE } from "@/lib/og/faq-copy";

const ROOT = process.cwd();
const FORBIDDEN = /\b(certified|guaranteed|safe|verified safe)\b/i;

const U8_ROUTES: { path: string; opengraphRel: string; title: string; description: string }[] = [
  { path: "/", opengraphRel: "src/app/opengraph-image.tsx", title: HOME_OG_TITLE, description: HOME_OG_DESCRIPTION },
  { path: "/faq", opengraphRel: "src/app/faq/opengraph-image.tsx", title: FAQ_OG_TITLE, description: FAQ_OG_DESCRIPTION },
  { path: "/x402/check-a-seller", opengraphRel: "src/app/x402/check-a-seller/opengraph-image.tsx", title: "", description: "" },
  { path: "/pricing", opengraphRel: "src/app/pricing/opengraph-image.tsx", title: "", description: "" },
  { path: "/signup", opengraphRel: "src/app/signup/opengraph-image.tsx", title: "", description: "" },
  { path: "/status", opengraphRel: "src/app/status/opengraph-image.tsx", title: "", description: "" },
  { path: "/sellers", opengraphRel: "src/app/sellers/opengraph-image.tsx", title: "", description: "" },
  { path: "/docs/api", opengraphRel: "src/app/docs/api/opengraph-image.tsx", title: "", description: "" },
  { path: "/docs/mcp", opengraphRel: "src/app/docs/mcp/opengraph-image.tsx", title: "", description: "" },
  { path: "/observatory", opengraphRel: "src/app/observatory/opengraph-image.tsx", title: "", description: "" },
  { path: "/observatory/state", opengraphRel: "src/app/observatory/state/opengraph-image.tsx", title: "", description: "" },
  { path: "/x402/statistics", opengraphRel: "src/app/x402/statistics/opengraph-image.tsx", title: "", description: "" },
  { path: "/decisions", opengraphRel: "src/app/decisions/opengraph-image.tsx", title: "", description: "" },
  { path: "/impact", opengraphRel: "src/app/impact/opengraph-image.tsx", title: "", description: "" },
  { path: "/about", opengraphRel: "src/app/about/opengraph-image.tsx", title: "", description: "" },
  { path: "/blog/[slug]", opengraphRel: "src/app/blog/[slug]/opengraph-image.tsx", title: "", description: "" },
  { path: "/sellers/[host]", opengraphRel: "src/app/sellers/[host]/opengraph-image.tsx", title: "", description: "" },
  { path: "/trust", opengraphRel: "src/app/trust/opengraph-image.tsx", title: "", description: "" },
  { path: "/for/agent-developers", opengraphRel: "src/app/for/agent-developers/opengraph-image.tsx", title: "", description: "" },
  { path: "/for/wallets", opengraphRel: "src/app/for/wallets/opengraph-image.tsx", title: "", description: "" },
  { path: "/for/operators", opengraphRel: "src/app/for/operators/opengraph-image.tsx", title: "", description: "" },
];

test("U12: /trust and /for/* page metadata defer to their own route image", () => {
  for (const rel of ["src/app/trust/page.tsx", "src/app/for/agent-developers/page.tsx", "src/app/for/wallets/page.tsx", "src/app/for/operators/page.tsx"]) {
    const src = readFileSync(join(ROOT, rel), "utf8");
    assert.match(src, /perRouteOgImage: true/, `${rel} must not pin the shared png`);
  }
});

test("U8a pages use per-route OG and distinct metadata image paths", () => {
  for (const row of U8_ROUTES) {
    assert.ok(existsSync(join(ROOT, row.opengraphRel)), `${row.path}: missing ${row.opengraphRel}`);
    const meta =
      row.title && row.description
        ? pageMetadata({ title: row.title, description: row.description, path: row.path, perRouteOgImage: true })
        : pageMetadata({ title: "T", description: "D", path: row.path, perRouteOgImage: true });
    const og = meta.openGraph as { images?: unknown } | undefined;
    assert.equal(og?.images, undefined, `${row.path} must not pin the shared png in metadata`);
    const tw = meta.twitter as { images?: unknown } | undefined;
    assert.equal(tw?.images, undefined, `${row.path} twitter.images must defer to route OG`);
  }
  const home = pageMetadata({ title: HOME_OG_TITLE, description: HOME_OG_DESCRIPTION, path: "/", perRouteOgImage: true });
  const faq = pageMetadata({ title: FAQ_OG_TITLE, description: FAQ_OG_DESCRIPTION, path: "/faq", perRouteOgImage: true });
  const defaultPg = pageMetadata({ title: "T", description: "D", path: "/playground" });
  const defImg = (defaultPg.openGraph as { images: Array<{ url: string }> }).images[0].url;
  assert.equal(defImg, `${SITE_URL}/opengraph-image.png`, "non-U8 pages keep shared png metadata");
  assert.notEqual(home.openGraph?.url, faq.openGraph?.url);
});

test("seller OGP copy hides host when latest counted is not delivered", () => {
  const hidden = buildSellerOgCopy({
    host: "api.secret.example",
    latestCountedDelivered: false,
    lastDeliveredDate: "2026-11-01",
  });
  assert.equal(hidden.includesHost, false);
  assert.equal(hidden.title, SELLER_OG_GENERIC_TITLE);
  assert.ok(!sellerOgVisibleText(hidden).includes("api.secret.example"));
  const shown = buildSellerOgCopy({
    host: "api.open.example",
    latestCountedDelivered: true,
    lastDeliveredDate: "2026-11-20",
  });
  assert.equal(shown.includesHost, true);
  assert.equal(shown.title, "api.open.example");
  assert.match(shown.description, /Last delivered 2026-11-20/);
  assert.doesNotMatch(sellerOgVisibleText(shown), /\b(ALLOW|WARN|BLOCK)\b/);
  assert.doesNotMatch(
    sellerOgVisibleText(
      buildSellerOgCopy({
        host: "api.example.com",
        latestCountedDelivered: true,
        lastDeliveredDate: "2026-11-01",
      }),
    ),
    /\b(ALLOW|WARN|BLOCK)\b/,
  );
});

test("home keeps a single route OG image (no colocated png)", () => {
  assert.ok(existsSync(join(ROOT, "src/app/opengraph-image.tsx")), "home opengraph-image.tsx");
  assert.ok(!existsSync(join(ROOT, "src/app/opengraph-image.png")), "duplicate home png removed");
  assert.ok(!existsSync(join(ROOT, "src/app/opengraph-image.alt.txt")), "alt moved to tsx");
  const home = pageMetadata({ title: HOME_OG_TITLE, description: HOME_OG_DESCRIPTION, path: "/", perRouteOgImage: true });
  const og = home.openGraph as { images?: unknown } | undefined;
  const tw = home.twitter as { images?: unknown } | undefined;
  assert.equal(og?.images, undefined, "home openGraph.images defers to route file");
  assert.equal(tw?.images, undefined, "home twitter.images defers to route file");
});

test("receipt and trust badge SVGs include measurement, not a guarantee", () => {
  const receipt = renderReceiptBadgeSvg(endpointReceiptBadge({ attemptCount: 1, settledCount: 1, deliveredCount: 1 }));
  assert.match(receipt, /<desc>measurement, not a guarantee<\/desc>/);
  assert.doesNotMatch(receipt, /<text[^>]*>[^<]*measurement, not a guarantee/);
  const trust = renderBadgeSvg(
    resolveBadgeState({ signed: false, recommendation: null, subject: "payee" }),
  );
  assert.match(trust, /measurement, not a guarantee/);
});

test("OG source strings avoid forbidden guarantee vocabulary", () => {
  const copyDir = join(ROOT, "src/lib/og");
  for (const name of readdirSync(copyDir)) {
    if (!name.endsWith("-copy.ts")) continue;
    const src = readFileSync(join(copyDir, name), "utf8");
    assert.doesNotMatch(src, FORBIDDEN, `forbidden words in ${name}`);
  }
  const sellerVisible = sellerOgVisibleText(
    buildSellerOgCopy({
      host: "api.example.com",
      latestCountedDelivered: true,
      lastDeliveredDate: "2026-11-01",
    }),
  );
  assert.doesNotMatch(sellerVisible, FORBIDDEN);
  for (const post of getAllPosts()) {
    const title = post.seoTitle ?? post.title;
    const desc = post.seoDescription ?? post.description;
    assert.doesNotMatch(`${title} ${desc}`, FORBIDDEN, `blog ${post.slug}`);
  }
});
test("seller share meta (og:*, twitter:*) hides the host unless the latest counted purchase was delivered", async () => {
  const { applySellerShareMeta, SELLER_OG_GENERIC_DESCRIPTION: GENERIC_DESC } = await import("@/lib/og/seller-og");
  const host = "agent.undelivered.example";
  const title = `${host}: x402 purchase results on Base, latest attempt 2026-11-20`;
  const description = `What happened when vet402 paid ${host} over x402 on Base: each purchase result.`;
  const base = pageMetadata({ title, description, path: `/sellers/${host}`, noindex: true, perRouteOgImage: true });
  const hidden = applySellerShareMeta(base, { host, latestCountedDelivered: false, title, description });
  const og = hidden.openGraph as Record<string, unknown>;
  const tw = hidden.twitter as Record<string, unknown>;
  for (const [k, v] of [["og:title", og.title], ["og:description", og.description], ["twitter:title", tw.title], ["twitter:description", tw.description]] as const) {
    assert.equal(typeof v, "string", k);
    assert.ok(!String(v).includes(host), `${k} must not carry the host when not delivered`);
  }
  assert.equal(og.title, SELLER_OG_GENERIC_TITLE);
  assert.equal(og.description, GENERIC_DESC);
  assert.equal(tw.title, SELLER_OG_GENERIC_TITLE);
  // The page's own <title>, meta description, canonical and robots stay as they were.
  assert.deepEqual(hidden.title, base.title);
  assert.equal(hidden.description, base.description);
  assert.deepEqual(hidden.robots, base.robots);
  assert.deepEqual(hidden.alternates, base.alternates);
  assert.equal(og.url, (base.openGraph as Record<string, unknown>).url);
  assert.equal(tw.card, "summary_large_image");

  const shown = applySellerShareMeta(base, { host, latestCountedDelivered: true, title, description });
  assert.equal((shown.openGraph as Record<string, unknown>).title, title);
  assert.equal((shown.twitter as Record<string, unknown>).description, description);
});

test("seller page metadata routes every return through the share-meta rule and the same signal as the OG image", () => {
  const page = readFileSync(join(ROOT, "src/app/sellers/[host]/page.tsx"), "utf8");
  const gen = page.slice(page.indexOf("export async function generateMetadata"), page.indexOf("export default async function"));
  const returns = gen.match(/\breturn\b/g) ?? [];
  const guarded = gen.match(/return applySellerShareMeta\(|return \{ \.\.\.meta,/g) ?? [];
  assert.equal(returns.length, guarded.length, "each generateMetadata return must go through applySellerShareMeta");
  assert.equal((gen.match(/loadSellerOgSignal\(host\)/g) ?? []).length, 2, "both branches read the shared delivery signal");
  assert.ok(/const meta = applySellerShareMeta\(/.test(gen), "the board branch wraps meta before spreading");
  const og = readFileSync(join(ROOT, "src/app/sellers/[host]/opengraph-image.tsx"), "utf8");
  assert.match(og, /loadSellerOgSignal\(host\)/, "the OG image uses the same signal");
});
