// buyFindAndBuy: holdUntilAcknowledged is opt-in only (sdk-s2b).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("buyFindAndBuy passes hold only when options.holdUntilAcknowledged is true", () => {
  const src = readFileSync(new URL("../src/find-and-buy.ts", import.meta.url), "utf8");
  assert.match(src, /options\.holdUntilAcknowledged === true/);
  assert.doesNotMatch(src, /holdUntilAcknowledged:\s*true,\s*\n\s*jobKeys/);
});