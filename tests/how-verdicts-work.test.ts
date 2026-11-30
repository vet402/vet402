import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { REASON_CODES } from "../src/lib/decision/reason-codes";
import { verdictTableRows } from "../src/lib/decision/verdict-table";
import {
  L1_FRESH_DAYS,
  L1_PAID_UNDELIVERED_BLOCK,
  L1_WINDOW_DAYS,
} from "../src/lib/decision/rules";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

const BANNED = /\b(we|our|us)\b|—|–/i;
const SEMICOLON = /;/;

function payerOrBoth(role: string) {
  return role === "payer" || role === "both";
}

function codesFromCanon(effect: "BLOCK" | "WARN" | "WARN_OR_BLOCK" | "none") {
  return new Set(
    REASON_CODES.filter((r) => payerOrBoth(r.role) && !r.retired && r.effect === effect).map((r) => r.code),
  );
}

test("verdictTableRows BLOCK and WARN codes match REASON_CODES", () => {
  const tables = verdictTableRows();
  assert.deepEqual(new Set(tables.block.map((r) => r.code)), codesFromCanon("BLOCK"));
  assert.deepEqual(new Set(tables.warn.map((r) => r.code)), codesFromCanon("WARN"));
  assert.deepEqual(new Set(tables.warnOrBlock.map((r) => r.code)), codesFromCanon("WARN_OR_BLOCK"));
  assert.deepEqual(new Set(tables.informational.map((r) => r.code)), codesFromCanon("none"));
  const meaning = new Map(REASON_CODES.map((r) => [r.code, r.meaning]));
  for (const row of [...tables.block, ...tables.warn, ...tables.warnOrBlock, ...tables.informational]) {
    assert.equal(row.meaning, meaning.get(row.code), `meaning drifted for ${row.code}`);
  }
});

test("how-verdicts-work page imports rule constants instead of hand-written window numbers", () => {
  const page = read("src/app/how-verdicts-work/page.tsx");
  assert.ok(page.includes("L1_FRESH_DAYS"));
  assert.ok(page.includes("L1_WINDOW_DAYS"));
  assert.ok(page.includes("L1_PAID_UNDELIVERED_BLOCK"));
  for (const n of new Set([L1_FRESH_DAYS, L1_WINDOW_DAYS])) {
    assert.doesNotMatch(page, new RegExp(`\\b${n}[- ]day`), `hand-written ${n}-day window`);
    assert.doesNotMatch(page, new RegExp(`over ${n} days`), `hand-written ${n} days`);
  }
  assert.ok(L1_PAID_UNDELIVERED_BLOCK >= 1);
  assert.doesNotMatch(page, /within 30 days/i);
  assert.doesNotMatch(page, /last 30[^\-]/i);
  assert.doesNotMatch(page, /\$\{30\}/);
});

function docParagraphProse(page: string): string {
  const parts: string[] = [];
  for (const m of page.matchAll(/className="doc-p">([\s\S]*?)<\/p>/g)) {
    parts.push(
      m[1]!
        .replace(/<[^>]+>/g, " ")
        .replace(/\{[^}]+\}/g, " ")
        .replace(/&apos;/g, "'")
        .replace(/\s+/g, " ")
        .trim(),
    );
  }
  return parts.join(" ");
}

test("how-verdicts-work prose style", () => {
  const page = read("src/app/how-verdicts-work/page.tsx");
  const prose = docParagraphProse(page);
  assert.doesNotMatch(prose, BANNED, "banned wording or dash");
  assert.doesNotMatch(prose, SEMICOLON, "semicolon in prose");
});

test("how-verdicts-work is listed in sitemap and llms.txt", () => {
  assert.ok(read("src/app/sitemap.ts").includes("/how-verdicts-work"));
  assert.ok(read("public/llms.txt").includes("https://vet402.com/how-verdicts-work"));
});