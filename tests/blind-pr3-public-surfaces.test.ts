// PR3: origin/main との公開面の差分（integrity 本文・openapi）を固定する。
// Run: npx tsx --test tests/blind-pr3-public-surfaces.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderIntegrityMarkdown } from "@/lib/markdown/public-pages";
import { integrityTermsAt } from "@/lib/integrity/integrity-page-terms";
import { integrity13Active, integrityUserAgentTerm } from "@/lib/integrity/integrity-copy";

const ROOT = join(import.meta.dirname, "..");
const BEFORE = new Date("2026-12-14T23:59:59.999Z");
const AFTER = new Date("2026-12-15T00:00:00.000Z");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

function stripBlindSaltsYaml(yaml: string): string {
  const start = yaml.indexOf("\n  /api/v1/observatory/blind/salts:");
  if (start < 0) return yaml;
  const end = yaml.indexOf("\n  /api/v1/observatory/nearai:", start);
  if (end < 0) throw new Error("blind/salts block not bounded");
  return yaml.slice(0, start) + yaml.slice(end);
}

test("/integrity.md: before 2026-12-15 the body matches origin/main byte-for-byte", () => {
  const mainMd = read("tests/fixtures/integrity-markdown-origin-main.txt");
  assert.equal(renderIntegrityMarkdown(BEFORE), mainMd);
});

test("/integrity: before 2026-12-15 term prose matches origin/main", () => {
  const mainTerms = JSON.parse(read("tests/fixtures/integrity-terms-origin-main.json")) as {
    id: string;
    title: string;
    text: string;
  }[];
  const terms = integrityTermsAt(BEFORE);
  assert.equal(terms.length, mainTerms.length);
  for (let i = 0; i < mainTerms.length; i++) {
    assert.equal(terms[i]!.id, mainTerms[i]!.id);
    assert.equal(terms[i]!.title, mainTerms[i]!.title);
    assert.equal(terms[i]!.text, mainTerms[i]!.text);
  }
});

test("/integrity routes revalidate at 60s so 1.3 copy can roll within a minute after 2026-12-15", () => {
  assert.match(read("src/app/integrity.md/route.ts"), /export const revalidate = 60;/);
  assert.match(read("src/app/integrity/page.tsx"), /export const revalidate = 60;/);
});

test("after 2026-12-15 integrity copy switches to 1.3", () => {
  assert.equal(integrity13Active(BEFORE), false);
  assert.equal(integrity13Active(AFTER), true);
  const beforeUa = integrityUserAgentTerm(BEFORE);
  const afterUa = integrityUserAgentTerm(AFTER);
  assert.equal(beforeUa.title, "vet402 buys under its own name");
  assert.equal(afterUa.title, "How vet402 buys");
  assert.ok(afterUa.text.includes("not listed while in use"));
  assert.notEqual(renderIntegrityMarkdown(BEFORE), renderIntegrityMarkdown(AFTER));
});

test("docs/openapi.yaml differs from origin/main only by blind/salts path", () => {
  const local = read("docs/openapi.yaml");
  const main = execSync("git show origin/main:docs/openapi.yaml", { cwd: ROOT, encoding: "utf8" });
  assert.equal(stripBlindSaltsYaml(local), main);
  assert.ok(local.includes("/api/v1/observatory/blind/salts:"));
  assert.doesNotMatch(local, /2026-12-15\.1/);
});