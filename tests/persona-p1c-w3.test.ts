// Persona audit P1 — work package W3 (UI, a11y, brand).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

test("home skip to paste link does not use RFC buttonClass", () => {
  const chrome = read("src/components/site/SiteChrome.tsx");
  const block = chrome.slice(chrome.indexOf("#lp-paste-url"), chrome.indexOf("Skip to the URL check") + 40);
  assert.doesNotMatch(block, /buttonClass/);
  const css = read("src/app/home.module.css");
  assert.match(css, /a\[href="#lp-paste-url"\]/);
});

test("home paste URL field stays at least 16px on narrow widths", () => {
  const css = read("src/app/home.module.css");
  const narrow = css.slice(css.indexOf("@media (max-width: 390px)"), css.indexOf("@media (max-width: 640px)"));
  assert.doesNotMatch(narrow, /\.pasteInput[\s\S]*font-size:\s*0\.8125rem/);
  assert.match(css, /\.pasteInput\s*\{[^}]*font-size:\s*1rem/);
});

test("docs F4 forecast note marks Japanese scope phrase with lang=ja", () => {
  const data = read("src/lib/docs/api-endpoints-data.tsx");
  assert.match(data, /lang="ja">名乗る買い手の場合<\/span>/);
});

test("PasteCheck announces Checking in the live region while loading", () => {
  const paste = read("src/components/site/home/PasteCheck.tsx");
  assert.match(paste, /phase === "loading" \?/);
  assert.match(paste, /data-testid="paste-live-loading"/);
  assert.match(paste, />\s*Checking\s*</);
});

// 2026-11-29 U10: the loading skeleton was removed. React reveals a Suspense boundary at least 300ms after the
// first paint, so the real page (h1 and counts) painted 300ms after the skeleton and set the LCP. The page's
// reads are cached and run together, so the real h1 now arrives in the first HTML. The intent of the old test
// (an h1 "State of x402" in the first paint) is kept by checking the page itself.
test("observatory state paints its own h1 first (no Suspense skeleton in front of it)", () => {
  assert.ok(!existsSync(join(process.cwd(), "src/app/observatory/state/loading.tsx")), "no loading.tsx on /observatory/state");
  const page = read("src/app/observatory/state/page.tsx");
  assert.match(page, /<h1 className="[^"]*">State of x402<\/h1>/);
  assert.doesNotMatch(page, /<Suspense\b/, "no Suspense boundary that would delay the reveal");
  const skel = read("src/components/site/DocLoadingSkeleton.tsx");
  assert.match(skel, /<h1 id="doc-loading-title"/, "the shared skeleton keeps its h1 for other routes");
});

test("home uses shared SiteHeader instead of a page-local bar", () => {
  const page = read("src/app/page.tsx");
  assert.doesNotMatch(page, /<header className=\{s\.wrap\}/);
  assert.match(read("src/components/site/SiteChrome.tsx"), /<SiteHeader \/>/);
});