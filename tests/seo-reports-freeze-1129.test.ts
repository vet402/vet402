// 2026-11-29 SEO: a frozen month is a fixed, hashed file, so /reports/{month} is indexable with a Dataset node.
// Unfrozen months, the empty index, and unreadable stores stay noindex and out of the sitemap.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { frozenMonthDatasetJsonLd, frozenMonthSitemapRows } from "@/lib/reports/freeze-seo";
import { SITE_URL } from "@/lib/site-url";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

const SUMMARY = {
  v: 1 as const,
  month: "2026-11",
  periodStart: "2026-11-01T00:00:00Z",
  periodEndExclusive: "2026-12-01T00:00:00Z",
  rowCount: 1234,
  contentSha256: "a".repeat(64),
  columns: ["purchase_id"],
  sort: ["attempted_at", "purchase_id"] as const,
  frozenAt: "2026-12-01T00:05:00.000000Z",
};

test("Dataset for a frozen month takes every value from the stored summary", () => {
  const ds = frozenMonthDatasetJsonLd(SUMMARY);
  assert.equal(ds["@type"], "Dataset");
  assert.equal(ds.url, `${SITE_URL}/reports/2026-11`);
  assert.equal(ds.temporalCoverage, "2026-11-01T00:00:00Z/2026-12-01T00:00:00Z");
  assert.equal(ds.dateModified, "2026-12-01");
  assert.match(ds.description, /1234 rows/);
  assert.ok(ds.description.includes(SUMMARY.contentSha256));
  assert.deepEqual(
    ds.distribution.map((d) => d.contentUrl),
    [`${SITE_URL}/api/v1/reports/2026-11.csv`, `${SITE_URL}/api/v1/reports/2026-11.json`],
  );
  assert.doesNotMatch(ds.creditText, /vet402 vet402/);
});

test("Dataset leaves the dates out instead of throwing when frozenAt is missing", () => {
  const ds = frozenMonthDatasetJsonLd({ ...SUMMARY, frozenAt: undefined as unknown as string });
  assert.equal("dateModified" in ds, false);
  assert.equal(ds.url, `${SITE_URL}/reports/2026-11`);
});

test("sitemap rows: none before any freeze, then /reports plus each frozen month", () => {
  assert.deepEqual(frozenMonthSitemapRows([]), []);
  const rows = frozenMonthSitemapRows([
    { month: "2026-11", frozenAt: "2026-12-01T00:05:00Z" },
    { month: "2026-12", frozenAt: "2027-01-01T00:04:00Z" },
  ]);
  assert.deepEqual(
    rows.map((r) => [r.url, r.lastModified]),
    [
      [`${SITE_URL}/reports`, "2027-01-01"],
      [`${SITE_URL}/reports/2026-11`, "2026-12-01"],
      [`${SITE_URL}/reports/2026-12`, "2027-01-01"],
    ],
  );
});

test("pages stay noindex unless frozen, and the sitemap reads freezes with a timeout", () => {
  const month = read("src/app/reports/[month]/page.tsx");
  assert.match(month, /noindex: !frozen/);
  assert.match(month, /state\.status === "frozen" \? \(\s*<script/);
  const index = read("src/app/reports/page.tsx");
  assert.match(index, /noindex: !\(months && months\.length > 0\)/);
  assert.match(index, /href="\/x402\/report\/2026-11"/);
  const sitemap = read("src/app/sitemap.ts");
  assert.match(sitemap, /frozenMonthSitemapEntries\(\)/);
  assert.match(sitemap, /monthly freeze read timeout/);
});

test("llms.txt names the monthly freezes", () => {
  assert.ok(read("public/llms.txt").includes("https://vet402.com/reports"));
});

test("reports index prose has no dashes or semicolons", () => {
  const index = read("src/app/reports/page.tsx");
  const jsx = [...index.matchAll(/>([^<>{}]+)</g)].map((m) => m[1]).join("\n");
  assert.equal(/[;—–]/.test(jsx), false);
  // The intro sentence once ended with a stray closing parenthesis after purchase_id.
  assert.doesNotMatch(index, /<\/code>\)\./);
});
