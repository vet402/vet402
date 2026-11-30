// 2026-11-30 SEO: pages with impressions and 0 clicks in the GSC window 2026-10-31..2026-11-27 whose title had
// held for at least two weeks of that window. GSC state has no per-page queries, so the copy says what each
// page holds. This test keeps the lengths a result shows, the public English rules, and the copy in the page.
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import {
  ACCURACY_DESCRIPTION,
  ACCURACY_H1,
  ACCURACY_TITLE,
  BLOG_DESCRIPTION,
  BLOG_TITLE,
  METHODOLOGY_SEO_TITLE,
  OBSERVATORY_STATE_LEAD_FALLBACK,
  OBSERVATORY_STATE_LEAD_SCOPE,
  SIGNUP_TITLE,
} from "@/lib/og/zero-click-1130-copy";
import { METHODOLOGY_BLURB, METHODOLOGY_TITLE } from "@/lib/observatory/methodology-copy";
import { OBSERVATORY_STATE_OG_DESCRIPTION, OBSERVATORY_STATE_OG_TITLE } from "@/lib/og/observatory-copy";
import { ledgerCountsSentence } from "@/lib/x402/aeo-faqs";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

const ROWS: [string, string, string | null, string][] = [
  ["/observatory/methodology", METHODOLOGY_SEO_TITLE, METHODOLOGY_BLURB, "src/app/observatory/methodology/page.tsx"],
  ["/observatory/state", OBSERVATORY_STATE_OG_TITLE, OBSERVATORY_STATE_OG_DESCRIPTION, "src/app/observatory/state/page.tsx"],
  ["/accuracy", ACCURACY_TITLE, ACCURACY_DESCRIPTION, "src/app/accuracy/page.tsx"],
  ["/blog", BLOG_TITLE, BLOG_DESCRIPTION, "src/app/blog/page.tsx"],
  ["/signup", SIGNUP_TITLE, null, "src/app/signup/layout.tsx"],
];

const PUBLIC_COPY = [
  METHODOLOGY_SEO_TITLE,
  METHODOLOGY_TITLE,
  METHODOLOGY_BLURB,
  OBSERVATORY_STATE_OG_TITLE,
  OBSERVATORY_STATE_OG_DESCRIPTION,
  OBSERVATORY_STATE_LEAD_FALLBACK,
  OBSERVATORY_STATE_LEAD_SCOPE,
  ACCURACY_TITLE,
  ACCURACY_DESCRIPTION,
  ACCURACY_H1,
  BLOG_TITLE,
  BLOG_DESCRIPTION,
  SIGNUP_TITLE,
];

test("the rendered <title> with the layout suffix fits 60 characters, and descriptions fit 160", () => {
  const template = read("src/app/layout.tsx").match(/template: "(%s[^"]*)"/)?.[1];
  assert.ok(template, "layout title template");
  for (const [path, title, description] of ROWS) {
    const rendered = template!.replace("%s", title);
    assert.ok(rendered.length <= 60, `${path} title ${rendered.length}: ${rendered}`);
    if (description) assert.ok(description.length <= 160, `${path} description ${description.length}`);
  }
});

test("the new copy follows the public English rules", () => {
  for (const t of PUBLIC_COPY) {
    assert.equal(/\b(we|our|us)\b/i.test(t), false, t);
    assert.equal(/[;—–]/.test(t), false, t);
    assert.doesNotMatch(t, /\b(certified|guaranteed|safe|best|most trusted)\b/i, t);
  }
});

test("each page reads its title from the shared copy, not a second literal", () => {
  for (const [path, , , file] of ROWS) {
    const src = read(file);
    assert.match(src, /title: (METHODOLOGY_SEO_TITLE|OBSERVATORY_STATE_OG_TITLE|ACCURACY_TITLE|BLOG_TITLE|SIGNUP_TITLE),/, path);
  }
  assert.match(read("src/app/observatory/methodology/page.tsx"), /headline: METHODOLOGY_SEO_TITLE,/);
  assert.match(read("src/app/accuracy/page.tsx"), /\{ACCURACY_H1\}<\/h1>/);
});

test("/accuracy no longer calls agent and wallet score verdicts seller verdicts, and drops the comparison with other products", () => {
  const src = read("src/app/accuracy/page.tsx");
  assert.doesNotMatch(ACCURACY_TITLE + ACCURACY_DESCRIPTION, /seller verdicts/i);
  assert.match(ACCURACY_DESCRIPTION, /agents and wallets/);
  assert.doesNotMatch(src, /Most trust products/);
});

test("/observatory/state leads with counts and the UTC read time, and prints no number when the ledger is unread", () => {
  const sentence = ledgerCountsSentence({ attempts: 23767, settled: 16481, delivered: 15122 }, "2026-11-30T00:07:10.000Z");
  assert.ok(sentence);
  assert.match(sentence!, /^As of 2026-11-30 00:07 UTC, /);
  assert.equal(ledgerCountsSentence({ attempts: 0, settled: 0, delivered: 0 }, "2026-11-30T00:07:10.000Z"), null);
  assert.equal(ledgerCountsSentence(null, null), null);
  assert.doesNotMatch(OBSERVATORY_STATE_LEAD_FALLBACK.replace(/\/api\/v1\//g, "").replace(/402/g, ""), /\d/);
  const src = read("src/app/observatory/state/page.tsx");
  assert.match(src, /ledgerCountsSentence\(stats\.l1, stats\.readAt\)/);
  assert.match(src, /OBSERVATORY_STATE_LEAD_FALLBACK/);
});

test("the methodology blurb keeps the L0, L1 and L2 definitions of the In 60 seconds box", () => {
  for (const level of ["L0", "L1", "L2"]) assert.match(METHODOLOGY_BLURB, new RegExp(level));
  assert.match(METHODOLOGY_BLURB, /non-empty 2xx/);
});

test("the new lead sentences written in the page source follow the same rules", () => {
  const leads: [string, string][] = [
    ["src/app/observatory/methodology/page.tsx", "vet402 checks each x402 endpoint at three levels, L0, L1 and L2, and this page defines each one."],
    ["src/app/accuracy/page.tsx", "This page counts what happened <em>after</em> vet402 returned a verdict."],
  ];
  for (const [file, line] of leads) {
    assert.ok(read(file).includes(line), `${file} lead`);
    const text = line.replace(/<[^>]+>/g, "");
    assert.equal(/\b(we|our|us)\b/i.test(text), false, text);
    assert.equal(/[;—–]/.test(text), false, text);
  }
});
