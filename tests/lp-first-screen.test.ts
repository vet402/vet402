// 2026-11-08 LP audit, findings 1–3 and the first-screen px table.
// The home page must not open on an outage strip, and the 375px stack must
// put the four counts above the purchase card.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  LIVENESS_PUBLIC_SENTENCE,
  freshLivenessCache,
  healthBodyUpdatesBanner,
  livenessBannerMessage,
} from "@/lib/health/banner-message";
import { cardDeliveredLabel, sellerRecordParts } from "@/lib/observatory/home-example";
import { explorerTxUrl, isPublicExplorerTxUrl } from "@/lib/observatory/chains";
import {
  assertHeroColumnAt960,
  assertNarrowMotionStops,
  assertReducedMotionStopsSpin,
} from "./helpers/assert-home-try-input-sizing";

const css = readFileSync("src/app/home-lp.module.css", "utf8");
const tryJob = readFileSync("src/components/site/home/HomeTryJob.tsx", "utf8");
const page = readFileSync("src/app/page.tsx", "utf8");
const banner = readFileSync("src/components/site/StatusBanner.tsx", "utf8");
const chrome = readFileSync("src/components/site/SiteChrome.tsx", "utf8");

test("the public health line is one sentence and names no internal system", () => {
  assert.equal(livenessBannerMessage("ok"), null);
  assert.equal(livenessBannerMessage("rate_limited"), null);
  assert.equal(livenessBannerMessage(undefined), null);
  assert.equal(livenessBannerMessage("degraded"), LIVENESS_PUBLIC_SENTENCE);
  assert.equal(livenessBannerMessage("error"), LIVENESS_PUBLIC_SENTENCE);
  assert.match(LIVENESS_PUBLIC_SENTENCE, /See status\.$/);
  assert.doesNotMatch(LIVENESS_PUBLIC_SENTENCE, /—|–|;|\b(we|our)\b|payee|indexer|upstream/i);
  assert.doesNotMatch(LIVENESS_PUBLIC_SENTENCE, /[“”‘’]/);
});

test("only a real verdict updates the line, including a 503 degraded body", () => {
  assert.equal(healthBodyUpdatesBanner(false, "degraded"), true);
  assert.equal(healthBodyUpdatesBanner(false, "error"), true);
  assert.equal(healthBodyUpdatesBanner(false, "ok"), false);
  assert.equal(healthBodyUpdatesBanner(false, "rate_limited"), false);
  assert.equal(healthBodyUpdatesBanner(false, undefined), false);
  assert.equal(healthBodyUpdatesBanner(true, "rate_limited"), false);
  assert.equal(healthBodyUpdatesBanner(true, undefined), false);
  assert.equal(healthBodyUpdatesBanner(true, ""), false);
  assert.equal(healthBodyUpdatesBanner(true, "ok"), true);
  assert.equal(healthBodyUpdatesBanner(true, "degraded"), true);
  assert.equal(healthBodyUpdatesBanner(true, "error"), true);
});

test("a cached failure sticks only when it is still the current sentence and fresh", () => {
  const now = 1_000_000;
  const ttl = 60_000;
  assert.equal(freshLivenessCache(null, now - 1_000, now, ttl), null);
  assert.equal(freshLivenessCache(LIVENESS_PUBLIC_SENTENCE, now - 1_000, now, ttl), LIVENESS_PUBLIC_SENTENCE);
  assert.equal(freshLivenessCache(LIVENESS_PUBLIC_SENTENCE, now - ttl - 1, now, ttl), undefined);
  assert.equal(
    freshLivenessCache("Upstream indexer degraded — payee lookups may return “not verifiable”.", now - 1_000, now, ttl),
    undefined,
  );
});

test("the home route does not paint the strip, and other routes keep a linked quiet line", () => {
  assert.match(chrome, /variant=\{isHome \? "quiet" : "strip"\}/);
  assert.match(banner, /variant === "quiet"/);
  assert.match(banner, /healthBodyUpdatesBanner/);
  assert.match(banner, /href="\/status"/);
  assert.doesNotMatch(banner, /amber/);
  assert.match(banner, /text-\[0\.8125rem\]/);
  assert.match(page, /HomeLivenessNote/);
  assert.doesNotMatch(page, /Upstream indexer|payee lookups/);
});

test("the first screen is a two-column grid that stacks on small viewports", () => {
  const hero = css.slice(css.indexOf(".hero {"), css.indexOf(".h1 {"));
  assert.match(hero, /grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assertHeroColumnAt960();
  assertReducedMotionStopsSpin();
  assertNarrowMotionStops();
  assert.match(css, /\.h1\s*\{[^}]*letter-spacing:\s*-0\.03em/);
  const textAt = page.indexOf("className={s.heroText}");
  const tryAt = page.indexOf("<HomeTryJob", textAt);
  assert.ok(textAt >= 0 && tryAt > textAt, "source order is hero text, then try job");
  assert.match(page, /className=\{s\.stats\}/);
});

test("a one-call seller row names the sample, and the day phrase does not wrap", () => {
  const small = sellerRecordParts(1, 1, 30);
  assert.equal(small.lead + small.days + small.tail, "1 of 1 paid calls in the last 30 days delivered.");
  const wide = sellerRecordParts(12, 20, 30);
  assert.equal(wide.lead + wide.days + wide.tail, "12 of 20 paid calls delivered, last 30 days");
  const partial = sellerRecordParts(2, 5, 30);
  assert.equal(partial.lead + partial.days + partial.tail, "Only 2 of 5 paid calls in the last 30 days delivered.");
  assert.match(css, /\.h1Line\s*\{[^}]*white-space:\s*nowrap/);
  assert.match(page, /Latest delivered vet402 purchase/);
  const capAt = page.indexOf("caption: `Latest delivered vet402 purchase");
  assert.ok(capAt > 0);
  const cap = page.slice(capAt, page.indexOf("`", capAt + "caption: `".length));
  assert.match(cap, /Latest delivered vet402 purchase, on \$\{/);
  assert.match(cap, /UTC/);
  assert.match(tryJob, /first\.caption/);
});

test("the headline leading is 1.16 with Geist and JetBrains Mono from next/font", () => {
  const h1 = css.slice(css.indexOf(".h1 {"), css.indexOf(".h1Line {"));
  assert.match(h1, /line-height:\s*1\.16/);
  assert.match(page, /Geist/);
  assert.match(page, /JetBrains_Mono/);
});

test("the first screen offers try-job and pricing without forbidden copy", () => {
  assert.match(page, /keyed calls a month/);
  assert.match(page, /href="\/pricing"/);
  assert.match(tryJob, /id="lp-check"/);
  assert.match(tryJob, /id="lp-paste-url"/);
  assert.equal(cardDeliveredLabel({ held: false, delivered: true, httpStatus: 200 }), "Yes");
  assert.equal(cardDeliveredLabel({ held: false, delivered: false, httpStatus: 500 }), "No");
  assert.equal(cardDeliveredLabel({ held: true, delivered: false, httpStatus: 400 }), "held, inconclusive");
  assert.match(tryJob, /\? "DELIVERED"/);
  assert.doesNotMatch(page, /yes, 2xx|lookups a month/);
  const lede = page.slice(page.indexOf("className={s.lede}"), page.indexOf("className={s.actions}"));
  assert.doesNotMatch(lede, /—|–|;|\b(we|our)\b/);
});

test("a bad health body and a fresh cache do not skip the next poll", () => {
  assert.match(banner, /if \(!healthBodyUpdatesBanner\(res\.ok, body\?\.status\)\) return/);
  assert.match(banner, /setInterval\(\(\) => load\(true\)/);
  assert.match(banner, /freshLivenessCache/);
  assert.doesNotMatch(banner, /writeCache\(next\)[\s\S]{0,80}healthBodyUpdatesBanner/);
});

test("a transaction link is https on a known explorer host", () => {
  const evm = `0x${"ab".repeat(32)}`;
  const hex = "ab".repeat(32);
  const sol = "1".repeat(87);
  const linked = [
    explorerTxUrl("eip155:8453", evm),
    explorerTxUrl("eip155:137", evm),
    explorerTxUrl("eip155:5042", evm),
    explorerTxUrl("eip155:4217", evm),
    explorerTxUrl("eip155:42220", evm),
    explorerTxUrl("eip155:56", evm),
    explorerTxUrl("eip155:42161", evm),
    explorerTxUrl("eip155:43114", evm),
    explorerTxUrl("solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", sol),
    explorerTxUrl("xrpl:0", hex),
    explorerTxUrl("stellar:pubnet", hex),
  ];
  for (const url of linked) assert.equal(isPublicExplorerTxUrl(url), true, String(url));
  assert.equal(isPublicExplorerTxUrl(`http://basescan.org/tx/${evm}`), false);
  assert.equal(isPublicExplorerTxUrl(`https://evil.example/tx/${evm}`), false);
  assert.equal(isPublicExplorerTxUrl(`https://basescan.org.evil.example/tx/${evm}`), false);
  assert.equal(isPublicExplorerTxUrl("javascript:alert(1)"), false);
  assert.equal(isPublicExplorerTxUrl(null), false);
  assert.ok((page.match(/isPublicExplorerTxUrl\(/g) ?? []).length >= 1);
});

test("the machine-readable description matches the page metadata, and paid prices are visible when offered", () => {
  assert.match(page, /description,/);
  assert.match(page, /title:\s*HOME_OG_TITLE/);
  assert.match(page, /homeDescription\(\)/);
  assert.doesNotMatch(page, /Pro is \$\{BILLING_PLANS\.pro\.monthlyUsd\} a month/);
  assert.doesNotMatch(page, /<PricingSection/);
  assert.match(page, /isStripeConfigured\(\)/);
  assert.match(page, /BILLING_PLANS\.pro\.monthlyUsd/);
  assert.match(page, /BILLING_PLANS\.scale\.monthlyUsd/);
});

test("CC BY links to the license, and the home page uses its own footer", () => {
  assert.match(page, /href="https:\/\/creativecommons.org\/licenses\/by\/4.0\/"/);
  assert.match(page, /const FOOT_LINKS/);
  assert.match(chrome, /isHome \? null : <SiteFooter/);
  assert.match(chrome, /<SiteHeader \/>/);
});

test("footer type, link underlines, and the quiet button border stay grey", () => {
  assert.match(css, /\.links a\s*\{[^}]*min-height:\s*44px/);
  assert.match(css, /\.footer\s*\{[^}]*font-size:\s*0\.75rem/);
  const verdictStripped = css.replace(/var\(--lp-[^)]+\)/g, "");
  const bad: string[] = [];
  for (const m of verdictStripped.matchAll(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/g)) {
    if (!(m[1] === m[2] && m[2] === m[3])) bad.push(m[0]);
  }
  assert.deepEqual(bad, []);
});

test("the home page sets Geist and JetBrains Mono via next/font on the lp root", () => {
  assert.match(page, /\$\{sans\.variable\} \$\{mono\.variable\}/);
  assert.match(page, /--font-lp-sans/);
  assert.match(page, /--font-lp-mono/);
  assert.match(page, /display:\s*"swap"/);
});

test("get-started card and sections use the shipped panel layout tokens", () => {
  assert.doesNotMatch(page, /style=\{\{ margin:/);
  assert.match(page, /<HomeGetStarted/);
  assert.match(page, /id="lp-get-started"/);
  assert.match(css, /\.panel\s*\{/);
  assert.match(css, /\.proof\s*\{/);
});

test("the live counts still say what delivered means (2026-11-10, kept when the middle became three entries)", () => {
  const norm = page.replace(/\s+/g, " ");
  assert.match(norm, /Delivered means a non-empty 2xx other than 202 Accepted, or a 202 Accepted whose result vet402 later fetched and found complete, with more than status words\. A 4xx is inconclusive, because it can come from the shape of/);
});
