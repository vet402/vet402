// フロント頁の密度上限（2026-11-10）。2026-12-28 lp-new で main の型を組み直した。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const HOME_MAIN_SECTION_MAX = 6;
const HOME_ENTRY_CARD_MAX = 0;

const page = readFileSync("src/app/page.tsx", "utf8");

function mainBlock(src: string): string {
  const start = src.indexOf("<main");
  const end = src.indexOf("</main>", start);
  assert.ok(start >= 0 && end > start);
  return src.slice(start, end);
}

test("main has at most HOME_MAIN_SECTION_MAX top-level sections", () => {
  const main = mainBlock(page);
  const sections = [...main.matchAll(/<section\b/g)];
  assert.ok(
    sections.length <= HOME_MAIN_SECTION_MAX,
    `sections=${sections.length}, max=${HOME_MAIN_SECTION_MAX}`,
  );
});

test("legacy entry_ TrackedLink cards stay removed; get-started replaced HomeCapabilities", () => {
  const cards = [...page.matchAll(/event: "entry_/g)];
  assert.equal(cards.length, HOME_ENTRY_CARD_MAX);
  assert.doesNotMatch(page, /HomeCapabilities/);
  assert.match(page, /<HomeGetStarted/);
});