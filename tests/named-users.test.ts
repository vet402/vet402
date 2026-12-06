// ============================================================
// vet402 — /integrations, the named users list (2026-12-07).
//
// Pins that every row carries a public https link and a quote of 15 words
// or fewer, that vet402's own copy keeps the public English rules
// (no we/our/us, no em dash, no semicolon, no ", not the", no call invite),
// that no email address reaches the page, and that the page is reachable
// from the footer and the sitemap. No DB, no network.
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  NAMED_USERS,
  NAMED_USER_SECTIONS,
  NAMED_USERS_COPY,
} from "@/lib/integrations/named-users";

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

const FORBIDDEN_ANYWHERE: [RegExp, string][] = [
  [/—/, "em dash"],
  [/–/, "en dash"],
  [/;/, "semicolon"],
  [/,\s*not the\b/i, '", not the" contrast'],
  [/\b(book|schedule|hop on|jump on)\s+a\s+call\b|\bcall with (me|us)\b/i, "call invite"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, "email address"],
];
const FORBIDDEN_VOICE: [RegExp, string][] = [[/\b(we|our|ours|us)\b/i, "we/our/us"]];

function check(label: string, text: string, rules: [RegExp, string][]) {
  for (const [re, name] of rules) {
    assert.doesNotMatch(text, re, `${label}: ${name} in ${JSON.stringify(text)}`);
  }
}

test("every row has a public https link, a short verbatim-style quote and a use sentence", () => {
  assert.ok(NAMED_USERS.length > 0);
  const urls = new Set<string>();
  for (const u of NAMED_USERS) {
    assert.match(u.url, /^https:\/\/[^\s]+$/, `${u.name}: url`);
    assert.ok(!urls.has(u.url), `${u.name}: duplicate url`);
    urls.add(u.url);
    assert.ok(u.quote.length > 0, `${u.name}: quote`);
    assert.ok(words(u.quote) <= 15, `${u.name}: quote has ${words(u.quote)} words`);
    assert.doesNotMatch(u.quote, /^["“]|["”]$/, `${u.name}: quote marks are added by the page`);
    assert.ok(u.use.length > 0 && words(u.use) <= 30, `${u.name}: use`);
    assert.match(u.date, /^\d{4}-\d{2}-\d{2}$/, `${u.name}: date`);
    assert.ok(u.account.length > 0, `${u.name}: account`);
    assert.ok(NAMED_USER_SECTIONS.some((s) => s.kind === u.kind), `${u.name}: kind`);
  }
});

test("no row links to a private channel", () => {
  for (const u of NAMED_USERS) {
    assert.doesNotMatch(u.url, /^mailto:|mail\.google\.com|gmail/i, `${u.name}: private channel`);
  }
});

test("vet402's own copy keeps the public English rules", () => {
  const own: [string, string][] = [
    ...Object.entries(NAMED_USERS_COPY).map(([k, v]) => [`copy.${k}`, v] as [string, string]),
    ...NAMED_USER_SECTIONS.flatMap((s) => [
      [`section.${s.kind}.title`, s.title] as [string, string],
      [`section.${s.kind}.lead`, s.lead] as [string, string],
    ]),
    ...NAMED_USERS.flatMap((u) => [
      [`${u.name}.name`, u.name] as [string, string],
      [`${u.name}.use`, u.use] as [string, string],
    ]),
  ];
  for (const [label, text] of own) {
    check(label, text, FORBIDDEN_ANYWHERE);
    check(label, text, FORBIDDEN_VOICE);
  }
  // Quotes are the person's own words, so their pronouns stay as written.
  // They still may not carry an em dash, a semicolon or an email address.
  for (const u of NAMED_USERS) check(`${u.name}.quote`, u.quote, FORBIDDEN_ANYWHERE);
});

test("the page states the criteria and the removal path, and shows no email address", () => {
  assert.ok(words(NAMED_USERS_COPY.criteria) <= 60);
  assert.match(NAMED_USERS_COPY.criteria, /public/);
  assert.match(NAMED_USERS_COPY.criteria, /badge/);
  assert.match(NAMED_USERS_COPY.removalUrl, /^https:\/\/github\.com\/vet402\/vet402\/issues/);
  const page = readFileSync("src/app/integrations/page.tsx", "utf8");
  assert.match(page, /NAMED_USERS_COPY\.criteria/);
  assert.match(page, /NAMED_USERS_COPY\.removal\b/);
  assert.doesNotMatch(page, /SUPPORT_EMAIL|SUPPORT_MAILTO|mailto:/);
  assert.doesNotMatch(page, /—/);
});

test("the page is linked from the footer and listed in the sitemap", () => {
  assert.match(readFileSync("src/components/site/SiteFooter.tsx", "utf8"), /href: "\/integrations"/);
  assert.match(readFileSync("src/app/sitemap.ts", "utf8"), /\$\{SITE_URL\}\/integrations`/);
});
