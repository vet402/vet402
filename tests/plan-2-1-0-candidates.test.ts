// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/plan-2-1-0-candidates.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const PLAN = join(process.cwd(), "docs/PLAN_2.1.0_candidates.md");

test("PLAN_2.1.0_candidates.md registers P2-1 E_INVALID_DECLARATION and bounds", () => {
  const text = readFileSync(PLAN, "utf8");
  assert.match(text, /P2-1/);
  assert.match(text, /declaration\.v2|declaration_acceptance\.v2/i);
  assert.match(text, /E_INVALID_DECLARATION/);
  assert.match(text, /minBytes.*maxBytes/i);
  assert.match(text, /rule_violation:schema/);
  assert.match(text, /rule_violation:latency/);
  assert.match(text, /NoAcceptanceFailWithoutProof/);
});

test("PLAN lists Phase 2 and 3 candidate IDs P2-1 through P3-3", () => {
  const text = readFileSync(PLAN, "utf8");
  for (const id of ["P2-1", "P2-2", "P2-3", "P3-1", "P3-2", "P3-3"]) {
    assert.match(text, new RegExp(id));
  }
});

test("PLAN P2-2 registers bulk route, enable flag, and USD-readable listing floor", () => {
  const text = readFileSync(PLAN, "utf8");
  assert.match(text, /GET \/api\/v1\/price-reference\/bulk/);
  assert.match(text, /PRICE_REFERENCE_ENABLED/);
  assert.match(text, /PRICE_REFERENCE_MIN_USD_READABLE_LISTINGS/);
});