// 2026-12-02 s01_index: AI citation answer pages get sitemap lastmod from real content
// revisions and follow links from /, /docs/api, and /x402 so Google re-crawls unindexed answers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import sitemap from "@/app/sitemap";
import { SITE_URL } from "@/lib/site-url";
import { getPostBySlug } from "@/lib/blog";
import sitemapLastmodByFile from "@/app/sitemap-lastmod.json";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

const BLOG_SLUG = "do-x402-sellers-deliver-after-payment-2026-11";

/** Q1–Q14 answer pages: path → last content revision (body, FAQ, or JSON-LD), verified from git log 2026-12-02 JST. */
export const AI_CITATION_ANSWER_LASTMOD: Readonly<Record<string, string>> = {
  "/x402/check-a-seller": "2026-11-30",
  "/x402/seller-reputation-api": "2026-11-30",
  "/docs/mcp": "2026-12-09", // 2026-12-09: the rules text it renders changed (202 failed counting)
  "/x402/trust-score": "2026-11-29",
  "/observatory": "2026-11-30",
  "/erc-8004": "2026-11-30",
  "/x402/agent-payment-safety": "2026-11-30",
  [`/blog/${BLOG_SLUG}`]: "2026-11-30",
};

const UNINDEXED_FOUR = [
  { href: "/x402/seller-reputation-api", label: "x402 seller reputation API" },
  { href: "/x402/trust-score", label: "x402 trust score" },
  { href: "/erc-8004", label: "ERC-8004 reputation feedback from x402 payments" },
  { href: `/blog/${BLOG_SLUG}`, label: "do x402 sellers deliver after payment" },
] as const;

test("each AI citation answer page is in the sitemap with the expected lastmod", async () => {
  const urls = await sitemap();
  for (const [path, day] of Object.entries(AI_CITATION_ANSWER_LASTMOD)) {
    const entry = urls.find((e) => e.url === `${SITE_URL}${path}`);
    assert.ok(entry, `sitemap missing ${path}`);
    const file = `src/app${path}/page.tsx`;
    const fromGit = sitemapLastmodByFile[file as keyof typeof sitemapLastmodByFile];
    const expected = typeof fromGit === "string" ? fromGit : day;
    const iso = String(entry!.lastModified).slice(0, 10);
    assert.equal(iso, expected, `${path}: lastmod ${iso}, expected ${expected}`);
  }
  const post = getPostBySlug(BLOG_SLUG);
  assert.equal(post?.updatedAt, AI_CITATION_ANSWER_LASTMOD[`/blog/${BLOG_SLUG}`]);
});

const HOME_FOOT_LABELS: Record<string, string> = {
  "/x402/seller-reputation-api": "Seller reputation API",
  "/x402/trust-score": "x402 trust score",
  "/erc-8004": "ERC-8004",
  [`/blog/${BLOG_SLUG}`]: "Do sellers deliver?",
};

test("home, API docs, and /x402 link to the four previously unindexed answer pages", () => {
  const home = read("src/app/page.tsx");
  const api = read("src/app/docs/api/page.tsx");
  const hub = read("src/app/x402/page.tsx");
  for (const { href, label } of UNINDEXED_FOUR) {
    for (const [name, src] of [
      ["docs/api", api],
      ["/x402", hub],
    ] as const) {
      assert.ok(src.includes(`href="${href}"`), `${name} missing link to ${href}`);
      assert.ok(src.includes(label), `${name} missing anchor text for ${href}`);
    }
    assert.ok(home.includes(`href: "${href}"`) || home.includes(`href="${href}"`), `home missing link to ${href}`);
    assert.ok(home.includes(HOME_FOOT_LABELS[href] ?? label), `home missing footer label for ${href}`);
  }
  const homeLinks = UNINDEXED_FOUR.reduce((n, { href }) => {
    const forms = [`href: "${href}"`, `href="${href}"`];
    return n + forms.reduce((c, form) => c + home.split(form).length - 1, 0);
  }, 0);
  assert.ok(homeLinks <= 4, "home has more than four links to the four answer pages");
});

test("observatory, FAQ, and check-a-seller each link the delivery post once", () => {
  const href = `/blog/${BLOG_SLUG}`;
  const label = "do x402 sellers deliver after payment";
  for (const file of [
    "src/app/observatory/page.tsx",
    "src/app/faq/page.tsx",
    "src/app/x402/check-a-seller/page.tsx",
  ]) {
    const src = read(file);
    assert.equal([...src.matchAll(new RegExp(`href="${href.replaceAll("/", "\\/")}"`, "g"))].length, 1, file);
    assert.ok(src.includes(label), `${file}: missing question anchor`);
  }
  const proseFiles = ["src/app/faq/page.tsx", "src/app/x402/check-a-seller/page.tsx"];
  for (const file of proseFiles) {
    const around = read(file).split(href).join("\n").split("\n").find((l) => l.includes(label)) ?? "";
    assert.doesNotMatch(around, /\b(we|our|us)\b/i, `${file}: link line`);
    assert.doesNotMatch(around, /[;—–]/, `${file}: link line`);
  }
});