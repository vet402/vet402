// Seller CI docs and llms.txt line: English copy rules and exported API.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");

test("docs/seller-ci.md avoids we, em dash and semicolon", () => {
  const doc = readFileSync(join(ROOT, "docs/seller-ci.md"), "utf8");
  const prose = doc.replace(/```[\s\S]*?```/g, "").replace(/`[^`]+`/g, "");
  assert.doesNotMatch(prose, /\bwe\b/i);
  assert.doesNotMatch(prose, /—/);
  assert.doesNotMatch(prose, /;/);
  assert.match(prose, /public ledger/);
  assert.match(prose, /does not charge sellers/);
});

test("public/llms.txt lists seller CI", () => {
  const llms = readFileSync(join(ROOT, "public/llms.txt"), "utf8");
  assert.match(llms, /Seller CI \(unpaid L0 lint\)/);
  assert.match(llms, /npx vet402 lint/);
  assert.doesNotMatch(llms.split("\n").find((l) => l.includes("Seller CI")) ?? "", /\bwe\b/i);
});