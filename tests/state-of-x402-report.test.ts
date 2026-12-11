import { createHash } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import sitemap from "@/app/sitemap";
import { SITE_URL } from "@/lib/site-url";
import sitemapLastmodByFile from "@/app/sitemap-lastmod.json";
import {
  parseReportMarkdown,
  reportDocumentText,
  sentencesFromReportMarkdown,
} from "@/lib/reports/markdown";

const REPORT_REL = "content/reports/state-of-x402-2026-11.md";
const REPORT_SHA256 = "97452966db1214c2125353472a3e1971b43be033ad57464f0d4efb7cc98ddf1b";

const PAGE_DESCRIPTION =
  "87.9 percent of vet402's paid call attempts with a final outcome came back with content, as of 2026-11-09 (UTC). By chain, and why paid x402 calls fail.";

test("report markdown sha256 is unchanged", () => {
  const raw = readFileSync(join(process.cwd(), REPORT_REL));
  const hash = createHash("sha256").update(raw).digest("hex");
  assert.equal(hash, REPORT_SHA256);
});

test("every sentence of the report markdown appears in the parsed text tree", () => {
  const markdown = readFileSync(join(process.cwd(), REPORT_REL), "utf8");
  const rendered = reportDocumentText(parseReportMarkdown(markdown));
  for (const sentence of sentencesFromReportMarkdown(markdown)) {
    assert.ok(rendered.includes(sentence), `missing sentence: ${sentence.slice(0, 80)}`);
  }
});

test("metadata description numbers all appear in the report markdown", () => {
  const markdown = readFileSync(join(process.cwd(), REPORT_REL), "utf8");
  const numbers = PAGE_DESCRIPTION.match(/\d[\d.]*%?|\d+/g) ?? [];
  for (const n of numbers) {
    assert.ok(markdown.includes(n.replace(/%$/, "")), `description number not in md: ${n}`);
  }
  assert.ok(markdown.includes("87.9"));
});

test("sitemap includes the dated State of x402 report", async () => {
  const url = `${SITE_URL}/x402/report/2026-11`;
  const entry = (await sitemap()).find((e) => e.url === url);
  assert.ok(entry, "missing /x402/report/2026-11");
  assert.equal(String(entry?.lastModified), sitemapLastmodByFile["src/app/x402/report/2026-11/page.tsx"]);
  assert.equal(entry?.changeFrequency, "yearly");
  assert.equal(entry?.priority, 0.7);
});
