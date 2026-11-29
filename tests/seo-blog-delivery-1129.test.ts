// 2026-11-29 SEO/AEO: a post on vet402.com/blog that counts delivery after payment from the public ledger.
// The AI citation check (13 questions, 0 cited) showed the answer pages exist but nothing points at them.
// A dated, reproducible data post is the kind of page other sites and answer engines cite.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import sitemap from "@/app/sitemap";
import { SITE_URL } from "@/lib/site-url";
import { getPostBySlug } from "@/lib/blog";

const SLUG = "do-x402-sellers-deliver-after-payment-2026-11";
const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

test("the delivery post exists with a short search title and a dataset", () => {
  const post = getPostBySlug(SLUG);
  assert.ok(post);
  // The layout template adds " | vet402". The rendered <title> is what has to fit 60.
  const template = read("src/app/layout.tsx").match(/template: "(%s[^"]*)"/)?.[1];
  assert.ok(template, "layout title template");
  const rendered = template!.replace("%s", post!.seoTitle ?? post!.title);
  assert.ok(rendered.length <= 60, `${rendered.length}: ${rendered}`);
  assert.ok((post!.seoDescription ?? post!.description).length <= 160);
  assert.equal(
    post!.dataset?.url,
    `${SITE_URL}/api/v1/observatory/export.csv?days=366`,
  );
  assert.match(post!.dataset!.retrievedAt, /^2026-11-29T\d{2}:\d{2}Z$/);
});

test("the delivery post prose has no we, semicolons, dashes, contrasts or revenue", () => {
  const post = getPostBySlug(SLUG)!;
  for (const t of [post.title, post.description, ...post.body]) {
    assert.equal(/\b(we|our|us)\b/i.test(t), false, t);
    assert.equal(/[;—–]/.test(t), false, t);
    assert.equal(/,\s+(not|rather than|instead of)\b/.test(t), false, t);
    assert.doesNotMatch(t, /\brevenue\b|\bMRR\b/i, t);
  }
});

test("the post states the delivered rule the ledger uses and the steps to repeat it", () => {
  const body = getPostBySlug(SLUG)!.body.join("\n");
  assert.match(body, /2xx other than 202 Accepted/);
  assert.match(body, /held_reason settled_4xx/);
  assert.match(body, /response_bytes is not 0/);
  assert.match(body, /whether the content is correct/);
});

test("the post is in the sitemap, llms.txt, and linked from the refunds page and the monthly report", async () => {
  assert.ok((await sitemap()).some((e) => e.url === `${SITE_URL}/blog/${SLUG}`));
  assert.ok(read("public/llms.txt").includes(`${SITE_URL}/blog/${SLUG}`));
  assert.ok(read("src/app/x402/refunds/page.tsx").includes(`/blog/${SLUG}`));
  assert.ok(
    read("src/app/x402/report/2026-11/page.tsx").includes(`/blog/${SLUG}`),
  );
});

test("the post page puts the dataset in BlogPosting.isBasedOn", () => {
  const src = read("src/app/blog/[slug]/page.tsx");
  assert.match(src, /isBasedOn:/);
  assert.match(src, /"@type": "Dataset"/);
});

test("the frozen month page, the report and /x402/statistics link the November pieces", async () => {
  const { MONTH_READING } = await import("@/lib/reports/freeze-seo");
  const hrefs = (MONTH_READING["2026-11"] ?? []).map((r) => r.href);
  assert.deepEqual(hrefs, ["/x402/report/2026-11", `/blog/${SLUG}`]);
  assert.match(read("src/app/reports/[month]/page.tsx"), /MONTH_READING\[parsed\.month\]/);
  assert.ok(read("src/app/x402/report/2026-11/page.tsx").includes('href="/reports/2026-11"'));
  const stats = read("src/app/x402/statistics/page.tsx");
  assert.ok(stats.includes('href="/x402/report/2026-11"'));
  assert.ok(stats.includes(`/blog/${SLUG}`));
});
