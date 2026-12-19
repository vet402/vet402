/**
 * Public price-reference docs must match the signed implementation:
 * untagged listings are not inferred, and protect_pass_rate_30d stays null in v1.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const DOCS = [
  "docs/operations/price-reference-capability-tags.md",
  "src/app/docs/api/page.tsx",
] as const;

test("public price-reference docs say untagged listings are not inferred", () => {
  for (const rel of DOCS) {
    const body = readFileSync(join(ROOT, rel), "utf8");
    assert.match(body, /推定しない/, `${rel} must say 推定しない`);
    assert.doesNotMatch(body, /URL inference|infers a bucket|from URL inference/i, `${rel} still describes URL inference`);
  }
});

test("public price-reference docs say Protect rate is null in the first release", () => {
  for (const rel of DOCS) {
    const body = readFileSync(join(ROOT, rel), "utf8");
    assert.match(body, /Protect 率は null/, `${rel} must say Protect 率は null`);
    assert.match(body, /protect_pass_rate_30d/, `${rel} must name protect_pass_rate_30d`);
  }
});
