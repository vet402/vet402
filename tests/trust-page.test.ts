// /trust draft page (U11, 2026-11-29). Public release waits on owner approval; copy is locked here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import sitemap from "@/app/sitemap";
import { SITE_URL } from "@/lib/site-url";
import {
  TRUST_H1,
  TRUST_LEAD,
  TRUST_METADATA_DESCRIPTION,
  TRUST_METADATA_TITLE,
  TRUST_NEUTRALITY_BODY,
  TRUST_SECTION_LINKS,
} from "@/lib/trust/trust-page-copy";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

const FORBIDDEN = /\b(we|our|us)\b|—|–|;|\bcertified\b|\bguaranteed\b|\bsafe\b/i;
const FORBIDDEN_METRICS = /\bMRR\b|\brevenue\b/i;

const FIVE_HREFS = [
  "/observatory/glossary",
  "/observatory/methodology",
  "/accuracy",
  "/corrections",
  "/integrity",
] as const;

test("trust page links to all five measurement pages with one click", () => {
  const page = read("src/app/trust/page.tsx");
  const copy = read("src/lib/trust/trust-page-copy.ts");
  for (const href of FIVE_HREFS) {
    assert.ok(page.includes(`href="${href}"`) || copy.includes(`"${href}"`), href);
  }
  assert.deepEqual(
    TRUST_SECTION_LINKS.map((s) => s.href),
    [...FIVE_HREFS],
  );
});

test("trust copy avoids forbidden English and MRR or revenue", () => {
  const english = [
    TRUST_H1,
    TRUST_LEAD,
    TRUST_METADATA_TITLE,
    TRUST_METADATA_DESCRIPTION,
    ...TRUST_SECTION_LINKS.flatMap((s) => [s.title, s.body, s.linkLabel]),
    TRUST_NEUTRALITY_BODY,
    "Contact and legal notice",
  ].join("\n");
  assert.doesNotMatch(english, FORBIDDEN);
  assert.doesNotMatch(english, FORBIDDEN_METRICS);
  assert.match(english, /measurements, not a guarantee/i);
});

test("trust neutrality body is the approved legal paragraph", () => {
  assert.match(TRUST_NEUTRALITY_BODY, /Sellers cannot pay to hide a result/);
  assert.match(TRUST_NEUTRALITY_BODY, /about once a week/);
});

test("trust page uses monochrome sheet, not .rfc-doc", () => {
  const page = read("src/app/trust/page.tsx");
  assert.match(page, /className="sheet/);
  assert.doesNotMatch(page, /\.rfc-doc/);
});

test("sitemap lists /trust", async () => {
  const urls = (await sitemap()).map((e) => e.url);
  assert.ok(urls.includes(`${SITE_URL}/trust`));
});

test("trust page links licenses and contact", () => {
  const copy = read("src/lib/trust/trust-page-copy.ts");
  assert.match(copy, /\$\{REPO\}\/LICENSE/);
  assert.match(copy, /LICENSE-DATA/);
  assert.match(copy, /\/legal\/notice#contact/);
  const page = read("src/app/trust/page.tsx");
  assert.match(page, /TRUST_LICENSE_MIT_HREF/);
  assert.match(page, /TRUST_CONTACT_HREF/);
});