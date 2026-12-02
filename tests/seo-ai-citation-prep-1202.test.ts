// 2026-12-02: preparation for the 12/6 AI citation remeasure.
// The 2026-11-29 check cited vet402.com on 0 of 13 questions. The remeasure itself stays a human step.
// This file locks the page sentences a model can quote: one answer, a read time to the minute, no semicolon.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { freshnessLines } from "@/lib/observatory/freshness";
import { statisticsHeadlineSentence } from "@/lib/x402/aeo-faqs";
import { REFUNDS_Q12_ANSWER, REFUNDS_Q12_LEAD } from "@/lib/x402/refunds-answers";

const read = (rel: string) => readFileSync(rel, "utf8");

test("the statistics headline names the read minute and does not use a semicolon", () => {
  const s = statisticsHeadlineSentence(
    { attempts: 23767, settled: 16481, delivered: 15122 },
    "2026-11-30T00:07:10.976Z",
  );
  assert.equal(
    s,
    "vet402 has attempted 23,767 paid x402 purchases. 16,481 settled on-chain and 15,122 came back delivered, as of 2026-11-30 00:07 UTC.",
  );
  assert.equal(s.includes(";"), false);
  assert.doesNotMatch(s, /\b(we|us|our)\b/i);
  assert.doesNotMatch(s, /[—–]/);
});

test("the statistics page, its FAQ, and the markdown lead share that headline", () => {
  const faq = read("src/lib/x402/aeo-faqs.ts");
  const page = read("src/app/x402/statistics/page.tsx");
  const md = read("src/lib/markdown/public-pages.ts");
  for (const [name, src] of [
    ["faq", faq],
    ["page", page],
    ["markdown", md],
  ] as const) {
    assert.match(src, /statisticsHeadlineSentence/, `${name} builds its own statistics headline`);
  }
  assert.doesNotMatch(md, /paid x402 purchases;/);
  assert.doesNotMatch(page, /formatReadDate/);
});

test("the refunds page answers what to do in one sentence, and the FAQ starts with that sentence", () => {
  assert.equal(REFUNDS_Q12_LEAD.includes(";"), false);
  assert.equal(REFUNDS_Q12_ANSWER.startsWith(`${REFUNDS_Q12_LEAD} `), true);
  assert.doesNotMatch(REFUNDS_Q12_ANSWER, /[—–;]/);
  assert.doesNotMatch(REFUNDS_Q12_ANSWER, /\b(we|us|our)\b/i);
  const src = read("src/app/x402/refunds/page.tsx");
  const h1 = src.indexOf("<h1");
  const h2 = src.indexOf("<h2", h1);
  assert.ok(src.slice(h1, h2).includes("{REFUNDS_Q12_LEAD}"));
  assert.match(src, /REFUNDS_Q12_ANSWER/);
});

test("llms.txt does not freeze a citation date in the key-figures heading, and its prose has no semicolon", () => {
  const llms = read("public/llms.txt");
  const heading = llms.split("\n").find((l) => l.startsWith("## Key figures"));
  assert.ok(heading);
  assert.doesNotMatch(heading, /\d{4}-\d{2}-\d{2}/);
  assert.equal(llms.includes(";"), false);
  assert.equal(llms.includes("—"), false);
  for (const line of freshnessLines()) {
    assert.equal(line.includes(";"), false, line);
  }
  const questions = llms.slice(llms.indexOf("## Questions"), llms.indexOf("## Definitions"));
  assert.match(questions, /ledger CSV retrieved 2026-11-29 13:47 UTC/);
});
