// docs/answers（買う側の問い 1 つに 1 枚）の形を守る。リンクの実在、語数、curl の引用符、判定の 5 つ、払い直しの案内、回数の文は README の 1 か所。
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const DIR = join(process.cwd(), "docs/answers");
const pages = readdirSync(DIR).filter((f) => f.endsWith(".md")).map((f) => ({ f, text: readFileSync(join(DIR, f), "utf8") }));
const fences = (t: string) => [...t.matchAll(/```(\w+)\n([\s\S]*?)```/g)].map((m) => ({ lang: m[1]!, code: m[2]! }));
const prose = (t: string) => t.replace(/```\w*\n[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");

test("README links each answer page, and links between pages resolve", () => {
  const readme = readFileSync("README.md", "utf8");
  assert.equal(pages.length, 7);
  for (const { f, text } of pages) {
    assert.ok(readme.includes(`(./docs/answers/${f})`), f);
    for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^https:/.test(m[1]!)) continue;
      const [path, anchor] = m[1]!.split("#") as [string, string?];
      const target = resolve(dirname(join(DIR, f)), path);
      assert.ok(existsSync(target), `${f}: ${m[1]}`);
      if (anchor) assert.ok(readFileSync(target, "utf8").split("\n").some((l) => /^#+ /.test(l) && l.replace(/^#+ /, "").toLowerCase().replace(/[^\w\- ]/g, "").replace(/ /g, "-") === anchor), `${f}: #${anchor}`);
    }
  }
});

test("each page is a question, stays under 900 words, and says what is not checked and when it was measured", () => {
  for (const { f, text } of pages) {
    assert.match(text.split("\n")[0]!, /^# .+\?$/, f);
    assert.ok(text.split(/\s+/).length <= 900, f);
    assert.match(text, /\n## What (vet402 has not checked|this does not cover)\n/, f);
    assert.match(text.slice(text.indexOf("\n## Measured\n")), /\b2026-\d\d-\d\d\b/, f);
    assert.doesNotMatch(prose(text), /—|;|, not |\b(we|our|us|guarantee[sd]?|insurance|audited)\b/i, f);
  }
});

test("URLs in curl lines stand in single quotes, and a page that explains BLOCK explains the other four answers", () => {
  for (const { f, text } of pages) {
    for (const { lang, code } of fences(text)) if (lang === "bash") assert.doesNotMatch(code.replace(/'[^']*'/g, "''"), /[?&"\s](?:url|q)=|"https?:/, f);
    if (/\bBLOCK\b/.test(text)) for (const v of ["ALLOW", "WARN", "NO RECORD", "NOT CHECKED"]) assert.ok(text.includes(v), `${f}: ${v}`);
  }
});

test("a page that names summary.do or after-pay says that no value clears a second payment", () => {
  const said = /Whatever value `summary\.do` has, do not pay again yet|Do not pay again on any value of summary\.do|No value of `do` clears a second payment|no value of its `summary\.do` means you may pay again/;
  const named = pages.filter(({ text }) => /summary\.do|\/after-pay/.test(text));
  assert.ok(named.length >= 4);
  for (const { f, text } of named) assert.match(text, said, f);
});

test("the free limit is written in README alone, so that one line changes with it", () => {
  for (const { f, text } of pages) assert.doesNotMatch(text, /\b1?,?\d{2,3} (free )?(calls|checks)\b|per IP|each UTC day/i, f);
  assert.equal([...readFileSync("README.md", "utf8").matchAll(/calls per IP each UTC day are free/g)].length, 1);
});
