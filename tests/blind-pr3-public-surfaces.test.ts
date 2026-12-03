// PR3: origin/main との公開面の差分（integrity 本文・openapi）を固定する。
// Run: npx tsx --test tests/blind-pr3-public-surfaces.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderIntegrityMarkdown } from "@/lib/markdown/public-pages";
import { integrityTermsAt } from "@/lib/integrity/integrity-page-terms";
import { integrity13Active, integrityUserAgentTerm } from "@/lib/integrity/integrity-copy";

const ROOT = join(import.meta.dirname, "..");
const BEFORE = new Date("2026-12-04T23:59:59.999Z");
const AFTER = new Date("2026-12-05T00:00:00.000Z");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

test("/integrity.md: before 2026-12-05 the body matches origin/main byte-for-byte", () => {
  const mainMd = read("tests/fixtures/integrity-markdown-origin-main.txt");
  assert.equal(renderIntegrityMarkdown(BEFORE), mainMd);
});

test("/integrity: before 2026-12-05 term prose matches origin/main", () => {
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

test("/integrity routes revalidate at 60s so 1.3 copy can roll within a minute after release", () => {
  assert.match(read("src/app/integrity.md/route.ts"), /export const revalidate = 60;/);
  assert.match(read("src/app/integrity/page.tsx"), /export const revalidate = 60;/);
});

test("release: legacy integrity before 2026-12-05; Integrity 1.3 on and after", () => {
  assert.equal(integrity13Active(BEFORE), false);
  assert.equal(integrity13Active(AFTER), true);
  const beforeUa = integrityUserAgentTerm(BEFORE);
  const afterUa = integrityUserAgentTerm(AFTER);
  assert.equal(beforeUa.title, "vet402 buys under its own name");
  assert.equal(afterUa.title, "How vet402 buys");
  assert.notEqual(renderIntegrityMarkdown(BEFORE), renderIntegrityMarkdown(AFTER));
  assert.match(afterUa.text, /Changed on 2026-12-05\./);
});

// 2026-12-03: this compared the file with origin/main, which can only hold before the merge (main went red on 071eae80).
// The lasting properties stay: the salts path is documented once and the next rules version is not published early.
test("docs/openapi.yaml documents blind/salts once and does not carry a future rules version", () => {
  const local = read("docs/openapi.yaml");
  assert.equal(local.split("\n  /api/v1/observatory/blind/salts:").length, 2);
  assert.doesNotMatch(local, /2026-12-15\.1/);
});
