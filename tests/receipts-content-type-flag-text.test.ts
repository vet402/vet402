// 受領証の content_type_match の説明は、実装（Content-Type に json が含まれるか）と同じことを言う（2026-12-27）。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { RECEIPT_FIELDS } from "@/lib/docs/receipts-page-text";

test("content_type_match is described as the json check the runner makes, not a comparison with the listing", () => {
  const runner = readFileSync("src/lib/observatory/l1-runner.ts", "utf8");
  assert.ok(runner.includes('const contentTypeMatch = contentType === null ? null : contentType.includes("json");'));
  const page = RECEIPT_FIELDS.find((f) => f.name.includes("content_type_match"))?.text ?? "";
  const api = readFileSync("docs/openapi.yaml", "utf8").match(/content_type_match:\n(?: {14}.*\n){2} {14}description: (.*)/)?.[1] ?? "";
  for (const text of [page, api]) {
    assert.match(text, /contained "json"/);
    assert.match(text, /does not compare the header with the listing/);
    assert.match(text, /null means vet402 did not compute it/);
  }
});
