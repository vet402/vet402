// 2026-11-30: hand-off notes live one file per change under docs/handoffs/changes/.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const DIR = "docs/handoffs/changes";

test("every hand-off note is named YYYY-MM-DD-<name>.md and starts with a dated heading", () => {
  const files = readdirSync(DIR).filter((f) => f !== "README.md");
  assert.ok(files.length >= 1, "at least one note");
  for (const f of files) {
    assert.match(f, /^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9._-]*\.md$/, `file name: ${f}`);
    const first = readFileSync(`${DIR}/${f}`, "utf8").split("\n")[0] ?? "";
    assert.match(first, /^## \d{4}-\d{2}-\d{2} \S/, `heading of ${f}`);
    assert.equal(first.slice(3, 13), f.slice(0, 10), `heading date matches file name: ${f}`);
  }
});

test("CHANGELOG.md is merged with union so two top entries do not conflict", () => {
  const attrs = readFileSync(".gitattributes", "utf8");
  assert.match(attrs, /^docs\/handoffs\/CHANGELOG\.md merge=union$/m);
});
