import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("PAY.md description and use_case length for pay-skills", () => {
  const raw = readFileSync("docs/drafts/pay-skills/vet402-check/PAY.md", "utf8");
  const description = raw.match(/^description: (.+)$/m)?.[1] ?? "";
  const use_case = raw.match(/^use_case: (.+)$/m)?.[1] ?? "";
  assert.ok(description.length >= 64 && description.length <= 255, `description len ${description.length}`);
  assert.ok(use_case.length >= 32 && use_case.length <= 255, `use_case len ${use_case.length}`);
});