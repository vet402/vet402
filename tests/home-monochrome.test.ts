// 2026-11-08 front page: neutral grey scale and named verdict colours on verdict marks only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync("src/app/home.module.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const page = readFileSync("src/app/page.tsx", "utf8");

const VERDICT_TOKEN = /--lp-verdict-/;

test("colour literals outside verdict tokens are neutral grey (R = G = B)", () => {
  const stripped = css.replace(/--lp-verdict-[^;]+;/g, "");
  const bad: string[] = [];
  for (const m of stripped.matchAll(/#([0-9a-f]{3}|[0-9a-f]{6})\b/gi)) {
    const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
    const [r, g, b] = [0, 2, 4].map((i) => h.slice(i, i + 2).toLowerCase());
    if (!(r === g && g === b)) bad.push(m[0]);
  }
  for (const m of stripped.matchAll(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/g)) {
    if (!(m[1] === m[2] && m[2] === m[3])) bad.push(m[0]);
  }
  assert.deepEqual(bad, []);
  assert.doesNotMatch(stripped, /hsl\(|oklch\(|color-mix\(/);
  assert.match(css, VERDICT_TOKEN);
});

test("hero keeps try-job and connect CTAs without a third hero buyer link", () => {
  const hero = page.slice(page.indexOf("className={s.heroGrid}"), page.indexOf("<HomeGetStarted"));
  assert.match(hero, /<FindFieldLink/);
  assert.match(hero, /href="\/connect"/);
  assert.match(readFileSync("src/components/site/home/FindFieldLink.tsx", "utf8"), /lp-paste-url/);
  assert.equal((page.match(/<h1\b/g) ?? []).length, 1);
});

test("read time is stamped and the memo route stays in the footer list", () => {
  const heroStats = readFileSync("src/components/site/home/HomeLatestPurchaseCard.tsx", "utf8");
  assert.match(heroStats, /<time dateTime=\{readAt\}>/);
  assert.match(page, /label: "The memo", href: "\/memo"/);
});