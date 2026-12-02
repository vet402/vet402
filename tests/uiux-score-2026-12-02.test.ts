// 2026-12-02 UI/UX score: the write-up stays, and the small copy fixes stay.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";

import { BILLING_PLANS } from "@/lib/billing/plans";
import { publicEnglishOk } from "@/lib/v4/public-english";
import {
  SELLERS_INDEX_OG_DESCRIPTION,
  SELLERS_INDEX_OG_TITLE,
  SIGNUP_OG_DESCRIPTION,
  SIGNUP_OG_TITLE,
  STATUS_OG_DESCRIPTION,
  STATUS_OG_TITLE,
} from "@/lib/og/scored-route-og";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

test("the 2026-12-02 score note records the six pages, the floor, and the rubric weights", () => {
  const doc = read("docs/uiux-score-2026-12-02.md");
  for (const path of ["/", "/sellers", "/pricing", "/signup", "/docs/api", "/status"]) {
    assert.ok(doc.includes(path), path);
  }
  assert.match(doc, /65\.2 \/ 100/);
  assert.match(doc, /95\.3/);
  assert.match(doc, /A1 12、A2 10、A3 12、A4 12、A5 10、A6 10、A7 10、A8 8、A9 8、A10 8/);
});

test("pricing details prose has no semicolon", async () => {
  const { PricingPageDetails } = await import("@/components/site/PricingPageDetails");
  const html = renderToStaticMarkup(PricingPageDetails());
  const text = html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
  assert.equal(text.includes(";"), false, text);
  assert.equal(publicEnglishOk(text), true);
});

test("status definitions keep the period on the verdict word", () => {
  const src = read("src/app/status/page.tsx");
  assert.match(src, /<strong>ok<\/strong>\. Scoring and payee lookups both answered\./);
  assert.match(src, /<strong>degraded<\/strong>\. The upstream indexer is behind/);
  assert.match(src, /<strong>error<\/strong>\. Scoring is failing outright\./);
  assert.doesNotMatch(src, /<strong>ok<\/strong>\{" "\}\s*\n\s*\. Scoring/);
});

test("the sellers index wraps host links instead of a comma run", () => {
  const src = read("src/components/site/sellers/SellersViews.tsx");
  assert.match(src, /flex list-none flex-wrap/);
  assert.match(src, /max-w-full break-all/);
  assert.doesNotMatch(src, /i > 0 \? ", " : ""/);
  assert.match(src, /Search by domain above for any other host/);
});

test("signup, status and the sellers index defer og:image to their own route", () => {
  for (const rel of ["src/app/signup/layout.tsx", "src/app/status/page.tsx", "src/app/sellers/page.tsx"]) {
    assert.match(read(rel), /perRouteOgImage: true/, rel);
  }
  for (const rel of [
    "src/app/signup/opengraph-image.tsx",
    "src/app/status/opengraph-image.tsx",
    "src/app/sellers/opengraph-image.tsx",
  ]) {
    assert.match(read(rel), /buildStaticRouteOg/);
  }
  const quota = BILLING_PLANS.free.monthlyLimit.toLocaleString("en-US");
  assert.equal(
    SIGNUP_OG_DESCRIPTION,
    `Create a vet402 API key for score lookups. Observatory, seller checks, and payee lookup stay public without a key. Free: ${quota} score lookups a month.`,
  );
  assert.match(read("src/app/signup/layout.tsx"), /score lookups/);
  for (const text of [
    SIGNUP_OG_TITLE,
    SIGNUP_OG_DESCRIPTION,
    STATUS_OG_TITLE,
    STATUS_OG_DESCRIPTION,
    SELLERS_INDEX_OG_TITLE,
    SELLERS_INDEX_OG_DESCRIPTION,
  ]) {
    assert.equal(publicEnglishOk(text), true, text);
  }
});

test("docs availability does not put a semicolon after the signup link", () => {
  const src = read("src/components/docs/ApiDocsRest.tsx");
  assert.match(src, /There is no waitlist\./);
  assert.doesNotMatch(src, /\/signup\s*\n\s*<\/Link>\s*\n\s*; there is no waitlist/);
});
