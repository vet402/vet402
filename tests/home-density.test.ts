// フロント頁の密度上限（2026-11-10）。セクション数・エントリカード数・語数の変更はオーナー承認が必要。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SITE_CAPABILITIES } from "@/lib/site/capabilities";

/** オーナー承認なしに main 直下の section を増やしてはいけない上限 */
/** FIX UX2: hero, entry cards, ERC-8004, use vet402, pricing (below the fold). 2026-12-01 LP cleanup.
 *  2026-12-09: 6 に。「Why you can rely on it」の節を実画面で見せ、オーナーが承認（「1〜3 は全部承認」）。 */
const HOME_MAIN_SECTION_MAX = 6;

/** 2026-12-25: entry cards became a three-phase capability grid (HOME_ENTRY_RULES superseded by lp-news). */
const HOME_ENTRY_CARD_MAX = 0;

/** 2026-11-10 改稿時の main 語数（ライブ数字ブロックを除く）。+10% まで許容 */
const HOME_MAIN_WORD_BASE = 142;
const HOME_MAIN_WORD_MAX = Math.ceil(HOME_MAIN_WORD_BASE * 1.1);

/** 1 枚のエントリカード文の語数上限 */
const HOME_ENTRY_SENTENCE_WORD_MAX = 25;

const page = readFileSync("src/app/page.tsx", "utf8");

function mainBlock(src: string): string {
  const start = src.indexOf("<main");
  const end = src.indexOf("</main>", start);
  assert.ok(start >= 0 && end > start);
  return src.slice(start, end);
}

function stripLiveNumbers(block: string): string {
  let out = block;
  const patterns = [
    /className=\{s\.heroFacts\}[\s\S]*?<\/div>\s*\) :/,
    /className=\{s\.facts\}[\s\S]*?<\/dl>/,
    /className=\{`?\$\{s\.record\}/,
    /fmt\([^)]*\)/g,
    /\{ledger[^}]*\}/g,
    /\{days[^}]*\}/g,
    /\{notDelivered\}/g,
    /\{inconclusiveSettled\}/g,
    /\{readAt[^}]*\}/g,
    /\{fmt\([^}]*\}\)/g,
  ];
  for (const re of patterns) {
    out = out.replace(re, " ");
  }
  return out;
}

function visibleWords(block: string): string[] {
  let text = block;
  text = text.replace(/\/\*[\s\S]*?\*\//g, " ");
  text = text.replace(/\{[^}]*\}/g, " ");
  text = text.replace(/<[^>]+>/g, " ");
  text = text.replace(/&apos;/g, "'");
  return text
    .split(/\s+/)
    .map((w) => w.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, ""))
    .filter((w) => w.length > 0);
}

test("main has at most HOME_MAIN_SECTION_MAX top-level sections", () => {
  const main = mainBlock(page);
  const sections = [...main.matchAll(/<section\b/g)];
  assert.ok(
    sections.length <= HOME_MAIN_SECTION_MAX,
    `sections=${sections.length}, max=${HOME_MAIN_SECTION_MAX}`,
  );
});

test("legacy entry_ TrackedLink cards were replaced by HomeCapabilities", () => {
  const cards = [...page.matchAll(/event: "entry_/g)];
  assert.equal(cards.length, HOME_ENTRY_CARD_MAX);
  assert.match(page, /HomeCapabilities/);
  const grid = readFileSync("src/components/site/home/HomeCapabilities.tsx", "utf8");
  for (const name of ["entry_before_pay", "entry_while_pay", "entry_after_pay"]) assert.match(grid, new RegExp(`"${name}"`));
});

test("capability sentences stay within HOME_ENTRY_SENTENCE_WORD_MAX words, and the list has a size cap", () => {
  assert.ok(SITE_CAPABILITIES.length <= 18, `items=${SITE_CAPABILITIES.length}`);
  for (const c of SITE_CAPABILITIES) {
    const n = c.sentence.split(/\s+/).filter(Boolean).length;
    assert.ok(n <= HOME_ENTRY_SENTENCE_WORD_MAX, `"${c.sentence}" has ${n} words`);
  }
});

test("main visible word count stays within HOME_MAIN_WORD_MAX", () => {
  const words = visibleWords(stripLiveNumbers(mainBlock(page)));
  assert.ok(
    words.length <= HOME_MAIN_WORD_MAX,
    `words=${words.length}, max=${HOME_MAIN_WORD_MAX} (base ${HOME_MAIN_WORD_BASE})`,
  );
});

test("entry events are listed in SITE_EVENTS", () => {
  const events = readFileSync("src/lib/site-events.ts", "utf8");
  for (const name of ["entry_before_pay", "entry_while_pay", "entry_after_pay"]) {
    assert.match(events, new RegExp(`"${name}"`));
  }
});
