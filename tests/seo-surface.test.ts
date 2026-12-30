// ============================================================
// vet402 — SEO / AEO / GEO / LLMO surface lock (2026-08-15).
//
// The public site already had per-page OG, FAQPage, llms.txt, and a sitemap.
// These assertions pin the remaining holes that still leak citations or
// hide the live product from crawlers and answer engines:
//   - the observatory is not in the footer index (so a crawler that only
//     follows the RFC index never finds the measurements)
//   - dashboard pages are indexable
//   - twitter:site is unset (cards cite no account)
//   - no RSS, no llms-full.txt, no well-known alias for llms.txt
//   - Organization sameAs is X-only (GitHub / npm are the other identities)
//   - security.txt still names a personal inbox the rest of the site left
// ============================================================
import { apiDocsPageText } from "./lib/api-docs-source";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import sitemap from "@/app/sitemap";
import { pageMetadata } from "@/lib/seo";
import { SUPPORT_EMAIL } from "@/lib/support";
import { SITE_URL } from "@/lib/site-url";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

test("every public indexable route is in the sitemap", async () => {
  const urls = new Set((await sitemap()).map((e) => e.url));
  for (const path of [
    "/",
    "/docs/api",
    "/accuracy",
    "/leaderboard",
    "/observatory",
    "/observatory/state",
    "/observatory/erc8004",
    "/observatory/methodology",
    "/payee",
    "/corrections",
    "/operator-log",
    "/faq",
    "/blog",
    "/x402/stablecoin-payments",
    "/x402/check-a-seller",
    "/x402/seller-reputation-api",
    "/x402/trust-score",
    "/x402/agent-payment-safety",
    "/x402/claude-cursor-spending-limit",
    "/x402/x402-payment-timed-out-retry",
    "/x402/report/2026-11",
    "/x402/chains",
    "/x402/statistics",
    "/x402/chains/base",
    "/x402/chains/solana",
    "/x402/chains/tempo",
    "/x402/chains/xrpl",
    "/x402/chains/arc",
    "/x402/chains/celo",
    "/x402/chains/stellar",
    "/x402/chains/arbitrum-one",
    "/x402/chains/bnb-chain",
    "/x402/chains/avalanche-c-chain",
    "/x402/chains/polygon",
    "/x402/chains/kaia",
    "/x402/chains/jpyc",
    "/erc-8004",
    "/x402/glossary",
    "/signup",
    "/legal/terms",
    "/legal/privacy",
    "/legal/notice",
    "/about",
  ]) {
    assert.ok(urls.has(`${SITE_URL}${path === "/" ? "/" : path}`), `sitemap missing ${path}`);
  }
  assert.ok(![...urls].some((u) => u.includes("/dashboard")), "dashboard must not be in the sitemap");
});

test("footer index names the observatory and the machine-citation files", () => {
  const footer = read("src/components/site/SiteFooter.tsx");
  assert.ok(footer.includes('href: "/observatory"'), "observatory must be in the RFC index");
  assert.ok(footer.includes('href: "/llms.txt"') || footer.includes('href: "/llms-full.txt"'));
  assert.ok(footer.includes("rss.xml"), "RSS must be linked from a crawlable surface");
});

test("dashboard is noindex", () => {
  const dash = read("src/app/dashboard/layout.tsx");
  assert.ok(/index:\s*false/.test(dash), "dashboard layout must set robots.index false");
});

test("twitter:site is the live handle on every card path", () => {
  const seo = read("src/lib/seo.ts");
  const layout = read("src/app/layout.tsx");
  assert.ok(seo.includes("@vet402_com"), "pageMetadata must set twitter.site");
  assert.ok(layout.includes("@vet402_com"), "root layout must set twitter.site");
});

// 2026-10-11: X の旧アカウント（アンダースコアが "vet" の直後に入る旧ハンドル）は 2026-10-10 に凍結された。
// Takeshi の決定で、公開面の X は Sen のアカウントを改名した @vet402_com を指す。旧ハンドルを戻さない。
test("the public surface points at the current X handle, never the suspended one (2026-10-11)", () => {
  const OLD = ["vet", "402"].join("_");
  for (const f of ["public/llms.txt", "src/app/layout.tsx", "src/app/page.tsx", "src/components/site/SiteFooter.tsx", "src/lib/seo.ts"]) {
    assert.ok(!read(f).includes(OLD), `${f} still names the suspended handle`);
  }
  assert.ok(read("src/components/site/SiteFooter.tsx").includes("https://x.com/vet402_com"));
  assert.ok(read("public/llms.txt").includes("https://x.com/vet402_com"));
});

test("Organization sameAs includes the other public identities", () => {
  const home = read("src/app/page.tsx");
  const seo = read("src/lib/seo.ts");
  const blob = home + seo;
  assert.ok(blob.includes("https://github.com/vet402/vet402"));
  assert.ok(blob.includes("https://www.npmjs.com/package/@vet402/sdk"));
  assert.ok(blob.includes("https://x.com/vet402_com"));
});

// 2026-11-27: "vet402" in search returned only veterinary course codes. The Organization says which vet402 it is.
test("Organization disambiguates vet402 and links the dataset DOI and plugin", () => {
  const seo = read("src/lib/seo.ts");
  assert.match(seo, /disambiguatingDescription: ORG_DISAMBIGUATING_DESCRIPTION/);
  assert.match(seo, /knowsAbout: \[\.\.\.ORG_KNOWS_ABOUT\]/);
  assert.ok(seo.includes('"https://doi.org/10.5281/zenodo.24195171",'));
  assert.ok(seo.includes('"https://github.com/vet402/vet402-plugin",'));
  assert.ok(seo.includes('"https://hermes-agent.nousresearch.com/marketplace/vet402",'));
});

test("seller record pages carry ItemPage JSON-LD and /erc8004 redirects to /erc-8004", () => {
  const seller = read("src/app/x402/sellers/[host]/page.tsx");
  assert.match(seller, /sellerItemPageJsonLd/);
  assert.match(seller, /sellerReputationDatasetJsonLd/);
  assert.match(seller, /indexable/);
  const cfg = read("next.config.ts");
  assert.match(cfg, /source: "\/erc8004", destination: "\/erc-8004", permanent: true/);
});

test("Organization carries @id and nested JSON-LD references it", () => {
  const seo = read("src/lib/seo.ts");
  assert.match(seo, /ORGANIZATION_ID = `\$\{SITE_URL\}\/#org`/);
  assert.match(seo, /publisher: publisherOrg\(\)/);
  const home = read("src/app/page.tsx");
  assert.match(home, /publisher: publisherOrg\(\)/);
});

test("pageMetadata noindex sets robots index:false, and defaults to indexable", () => {
  const indexed = pageMetadata({ title: "T", description: "D", path: "/x" });
  assert.equal(indexed.robots, undefined, "default pages carry no robots override (indexable)");
  const hidden = pageMetadata({ title: "T", description: "D", path: "/x", noindex: true });
  assert.deepEqual(hidden.robots, { index: false, follow: true });
});

test("agent passport noindexes unregistered ids (no infinite indexable soft-404 space)", () => {
  const src = read("src/app/agent/[agentId]/page.tsx");
  // The passport page must gate indexability on a registered identity, not on
  // integer format — otherwise /agent/{any-integer} is an indexable thin page.
  assert.ok(
    src.includes("noindex: !(await agentHasRegisteredIdentity"),
    "generateMetadata must set noindex when the agent has no registered identity",
  );
});

test("answer-engine crawlers are named in robots.ts", () => {
  const robots = read("src/app/robots.ts");
  for (const ua of [
    "Google-CloudVertexBot",
    "MistralAI-User",
    "YouBot",
    "Applebot",
    "Bingbot",
  ]) {
    assert.ok(robots.includes(`"${ua}"`), `robots.ts must name ${ua}`);
  }
});

test("llms-full.txt is generated from the same FAQ and blog sources the HTML uses", () => {
  const route = read("src/app/llms-full.txt/route.ts");
  assert.ok(route.includes("FAQS"), "must import FAQ data, not a second copy");
  assert.ok(route.includes("getAllPosts") || route.includes("BLOG_POSTS"));
  assert.ok(route.includes("text/plain"));
});

test("RSS is built from the blog module", () => {
  const route = read("src/app/blog/rss.xml/route.ts");
  assert.ok(route.includes("getAllPosts"));
  assert.ok(route.includes("application/rss+xml"));
});

test("well-known llms.txt aliases the canonical file", () => {
  const cfg = read("next.config.ts");
  assert.ok(cfg.includes("/.well-known/llms.txt"));
  assert.ok(cfg.includes("/llms.txt"));
});

test("security.txt names the same support inbox the site uses", () => {
  const txt = read("public/.well-known/security.txt");
  assert.ok(txt.includes(`mailto:${SUPPORT_EMAIL}`), `expected ${SUPPORT_EMAIL}`);
  assert.ok(!txt.includes("kzmttkc314@gmail.com"), "personal inbox must not be the disclosure contact");
});

const SECURITY_TXT_CANONICAL = "https://vet402.com/.well-known/security.txt";

test("security.txt satisfies RFC 9116 mandatory fields and canonical URL", () => {
  const txt = read("public/.well-known/security.txt");
  const lines = txt
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  const fields = new Map<string, string[]>();
  for (const line of lines) {
    const i = line.indexOf(":");
    assert.ok(i > 0, `malformed line: ${line}`);
    const key = line.slice(0, i).trim();
    const val = line.slice(i + 1).trim();
    if (!fields.has(key)) fields.set(key, []);
    fields.get(key)!.push(val);
  }
  assert.ok(fields.has("Contact"), "Contact is mandatory (RFC 9116 §2.5.3)");
  assert.ok(fields.get("Contact")!.some((v) => v.startsWith("mailto:")));
  assert.ok(fields.has("Expires"), "Expires is mandatory (RFC 9116 §2.5.5)");
  const expires = fields.get("Expires")![0]!;
  assert.ok(!Number.isNaN(Date.parse(expires)), `Expires must be a valid date: ${expires}`);
  assert.ok(Date.parse(expires) > Date.now(), "Expires must be in the future");
  const canonical = fields.get("Canonical") ?? [];
  assert.equal(canonical.length, 1, "Canonical must appear once");
  assert.equal(canonical[0], SECURITY_TXT_CANONICAL, "Canonical must name this file");
  assert.ok(!/^Canonical: https:\/\/vet402\s*$/m.test(txt), "Canonical must not omit .com");
  const policy = fields.get("Policy") ?? [];
  assert.ok(policy.some((p) => p === "https://vet402.com/security"), "Policy must point at /security");
  const ack = fields.get("Acknowledgments") ?? [];
  assert.ok(ack.length >= 1, "Acknowledgments must be present");
});

test("FAQ does not tell a machine that scoring-chain Base is the whole product", () => {
  const faq = read("src/components/site/faq-data.ts");
  assert.ok(/observatory/i.test(faq), "FAQ must mention the observatory when it talks about chains");
});

test("payee lookup carries HowTo JSON-LD for answer engines", () => {
  const payee = read("src/app/payee/page.tsx");
  assert.ok(payee.includes('"HowTo"') || payee.includes("'HowTo'"));
});

test("methodology and API docs carry TechArticle JSON-LD", () => {
  const method = read("src/app/observatory/methodology/page.tsx");
  const docs = apiDocsPageText();
  assert.ok(method.includes("TechArticle"));
  assert.ok(docs.includes("TechArticle"));
});

test("public pages go through pageMetadata (or the blog article builder)", () => {
  const pages = [
    "src/app/faq/page.tsx",
    "src/app/accuracy/page.tsx",
    "src/app/observatory/page.tsx",
    "src/app/payee/page.tsx",
    "src/app/docs/api/page.tsx",
    "src/app/blog/page.tsx",
    "src/app/blog/[slug]/page.tsx",
  ];
  for (const p of pages) {
    assert.ok(existsSync(join(ROOT, p)), p);
    const src = read(p);
    assert.ok(
      src.includes("pageMetadata") || src.includes("openGraph"),
      `${p} must set per-page Open Graph`,
    );
  }
});
