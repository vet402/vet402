// 2026-11-08 front page: neutral grey scale and named verdict colours on verdict marks only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync("src/app/home-lp.module.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const page = readFileSync("src/app/page.tsx", "utf8");
const tryJob = readFileSync("src/components/site/home/HomeTryJob.tsx", "utf8");

const LP_TOKEN = /var\(--lp-/;

test("colour literals outside lp verdict tokens are neutral grey (R = G = B)", () => {
  const stripped = css.replace(/var\(--lp-[^)]+\)/g, "");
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
  assert.match(readFileSync("src/app/globals.css", "utf8"), /--lp-allow/);
  assert.match(css, LP_TOKEN);
});

test("hero keeps try-job and connect CTAs without a third hero buyer link", () => {
  const heroEnd = page.indexOf("<HomeTryJob", page.indexOf("className={s.heroText}"));
  const hero = page.slice(page.indexOf("className={s.heroText}"), heroEnd > 0 ? heroEnd : undefined);
  assert.match(hero, /HOME_CONNECT_BUTTON/);
  assert.match(hero, /CopyPromptButton/);
  const pills = [...hero.matchAll(/className=\{s\.(btn|btnQuiet)\}/g)];
  assert.equal(pills.length, 2);
  assert.match(tryJob, /id="lp-paste-url"/);
  assert.equal((page.match(/<h1\b/g) ?? []).length, 1);
});

test("read time is stamped and the memo route stays in the footer list", () => {
  assert.match(page, /<time dateTime=\{readAt\}>/);
  assert.match(page, /label: "The memo", href: "\/memo"/, "LEARN_LINKS includes memo");
});