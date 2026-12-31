/**
 * U12c (2026-11-29): paper frame only on methodology document routes.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  PAPER_APP_PAGE_PATHS,
  isPaperRoute,
} from "@/lib/design/paper-routes";
import { liveStatusLabel } from "@/lib/about/live-status-label";
import { X402_ECONOMY_SERIES } from "@/lib/site/x402-doc-head";
import { MemoPageMeta } from "@/components/site/home/MemoPageMeta";
import { invalidPayeeAddressHtml } from "@/lib/payee/invalid-address-page";

/** Frozen public pages may still carry the old paper masthead until thawed. */
const FROZEN_PAPER_FRAME_PAGES = new Set([
  "src/app/tokyo/page.tsx",
  "src/app/ethonline/page.tsx",
  // 2026-12-31: 登記後だけ出る /ja/legal/notice は英語の /legal/notice と同じ rfc-doc 枠を使う。
  "src/app/ja/legal/notice/page.tsx",
]);

const PAPER_MARKERS = [
  "Independent Measurement",
  "[Page 1]",
  'className="rule-double',
] as const;

const FORBIDDEN_PAPER_IMPORTS = [
  { from: "@/lib/about/live-status-label", name: "liveStatusLabel" },
  { from: "@/lib/site/x402-doc-head", name: "X402_ECONOMY_SERIES" },
] as const;

const FORBIDDEN_PAPER_CLASSES = [
  "doc-head",
  "doc-head-col",
  "doc-head-compact",
  "doc-title",
  'className="rule-double',
] as const;

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

function walkAppPages(dir = "src/app", acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walkAppPages(p, acc);
    else if (name === "page.tsx") acc.push(p.split("\\").join("/"));
  }
  return acc;
}

function renderedText(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

test("isPaperRoute matches the five methodology groups", () => {
  assert.equal(isPaperRoute("/observatory/methodology"), true);
  assert.equal(isPaperRoute("/integrity/"), true);
  assert.equal(isPaperRoute("/accuracy"), true);
  assert.equal(isPaperRoute("/corrections"), true);
  assert.equal(isPaperRoute("/legal/terms"), true);
  assert.equal(isPaperRoute("/legal/privacy"), true);
  assert.equal(isPaperRoute("/legal/notice"), true);
  assert.equal(isPaperRoute("/pricing"), false);
  assert.equal(isPaperRoute("/trust"), false);
  assert.equal(isPaperRoute("/observatory/glossary"), false);
});

test("paper app page list matches rfc-doc methodology set", () => {
  assert.deepEqual(new Set(PAPER_APP_PAGE_PATHS), new Set([
    "src/app/observatory/methodology/page.tsx",
    "src/app/integrity/page.tsx",
    "src/app/accuracy/page.tsx",
    "src/app/corrections/page.tsx",
    "src/app/legal/terms/page.tsx",
    "src/app/legal/privacy/page.tsx",
    "src/app/legal/notice/page.tsx",
    "src/app/ja/legal/notice/page.tsx",
  ]));
});

test("paper routes keep the paper frame markers", () => {
  for (const rel of PAPER_APP_PAGE_PATHS) {
    const body = readFileSync(rel, "utf8");
    assert.match(body, /Independent Measurement/, `${rel} keeps masthead`);
    assert.match(body, /rule-double/, `${rel} keeps double rule`);
  }
});

test("non-paper app pages omit paper imports, masthead classes, and marker strings", () => {
  const paper = new Set<string>(PAPER_APP_PAGE_PATHS);
  const bad: string[] = [];
  for (const rel of walkAppPages()) {
    if (paper.has(rel) || FROZEN_PAPER_FRAME_PAGES.has(rel)) continue;
    const body = stripComments(readFileSync(rel, "utf8"));
    for (const imp of FORBIDDEN_PAPER_IMPORTS) {
      if (body.includes(`from "${imp.from}"`)) bad.push(`${rel}: import ${imp.from}`);
    }
    for (const cls of FORBIDDEN_PAPER_CLASSES) {
      if (body.includes(cls)) bad.push(`${rel}: ${cls}`);
    }
    for (const marker of PAPER_MARKERS) {
      if (body.includes(marker)) bad.push(`${rel}: ${marker}`);
    }
  }
  assert.deepEqual(bad, []);
});

test("memo page meta renders without paper masthead vocabulary", () => {
  const html = renderToStaticMarkup(
    createElement(MemoPageMeta, { latestPurchaseAt: null, readAt: null }),
  );
  const text = renderedText(html);
  assert.equal(text.includes("Network Working Group"), false);
  assert.equal(text.includes("Category"), false);
  assert.equal(text.includes(X402_ECONOMY_SERIES), false);
  assert.ok(text.includes(liveStatusLabel(null, null)), "status line may use the label function");
  assert.ok(text.includes("The vet402 memo"));
  assert.ok(text.includes("Status:"));
});

test("malformed payee HTML omits paper masthead lines", () => {
  const html = invalidPayeeAddressHtml();
  const text = renderedText(html);
  assert.equal(text.includes("Independent Measurement"), false);
  assert.equal(text.includes(X402_ECONOMY_SERIES), false);
  assert.ok(text.includes("vet402"));
});

test("SiteFooter shows [Page 1] only when isPaperRoute is true", () => {
  const footer = readFileSync("src/components/site/SiteFooter.tsx", "utf8");
  assert.match(footer, /isPaperRoute\(pathname\)/);
  assert.match(footer, /\[Page 1\]/);
});
test("page-meta columns stack one item per line at every width (not only inside a media query)", () => {
  const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
  const outside = css.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
  assert.match(outside, /\.page-meta-col\s*\{[^}]*flex-direction:\s*column/);
  assert.match(outside, /\.page-meta-col > \*\s*\{[^}]*display:\s*block[^}]*overflow-wrap:\s*anywhere/);
});
