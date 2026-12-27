// 「APIs delivered」は届いた端点の数。支払えただけの端点の数（endpointsSettled）を出さない（2026-12-27）。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("the APIs delivered figure on the home page reads endpointsDelivered, never endpointsSettled", () => {
  const page = readFileSync("src/app/page.tsx", "utf8");
  assert.match(page, /const endpointsDelivered = stats && stats\.l1\.endpointsDelivered > 0 \? stats\.l1\.endpointsDelivered : null;/);
  assert.doesNotMatch(page, /l1\.endpointsSettled\b/);
  assert.match(page, /<dt>APIs delivered<\/dt>\s*<dd>\{fmt\(endpointsDelivered\)\}<\/dd>|<dd>\{fmt\(endpointsDelivered\)\}<\/dd>\s*<dt>APIs delivered<\/dt>/);
});
