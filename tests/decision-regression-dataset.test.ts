// F20: pinned decision regression dataset matches the current formula_version.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RESEARCH_DATASET_RULES_AT, rulesVersionAt } from "@/lib/decision/rules-version";
import {
  assertDecisionRegressionCase,
  type DecisionRegressionDataset,
} from "@/lib/research-dataset/decision-regression";

const FIXTURE = join(process.cwd(), "tests/fixtures/decision-regression/v1.json");

const dataset = JSON.parse(readFileSync(FIXTURE, "utf8")) as DecisionRegressionDataset;

test("dataset pins the live formula_version", () => {
  assert.equal(dataset.schema, "vet402.decision-regression/1");
  assert.equal(dataset.formula_version, rulesVersionAt(RESEARCH_DATASET_RULES_AT));
});

test("dataset includes ALLOW, WARN, and BLOCK", () => {
  const recs = new Set(dataset.cases.map((c) => c.expected.recommendation));
  assert.deepEqual([...recs].sort(), ["ALLOW", "BLOCK", "WARN"]);
});

for (const testCase of dataset.cases) {
  test(`regression case ${testCase.id}`, () => {
    assert.doesNotThrow(() => assertDecisionRegressionCase(testCase));
  });
}