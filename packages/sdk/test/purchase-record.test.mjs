import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("purchase-record subpath exports gather, sheet and page", async () => {
  const m = await import("../dist/purchase-record.js");
  assert.equal(typeof m.gatherPurchase, "function");
  assert.equal(typeof m.purchaseSheet, "function");
  assert.equal(typeof m.purchasePage, "function");
  assert.equal(typeof m.OUTCOME_SENTENCE, "object");
});

test("package.json lists ./purchase-record in exports", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.ok(pkg.exports["./purchase-record"]?.import?.includes("purchase-record"));
});

test("index.ts does not re-export purchase-record", () => {
  const index = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.doesNotMatch(index, /purchase-record/);
});