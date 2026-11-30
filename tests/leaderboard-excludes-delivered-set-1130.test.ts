// 2026-11-30: the l1_delivered benchmark set must not reach the public leaderboard (addresses stay private).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DELIVERED_SET_NAME } from "../src/lib/benchmark/delivered-set";

test("leaderboard query excludes the l1_delivered benchmark set", () => {
  const src = readFileSync(new URL("../src/lib/db/leaderboard.ts", import.meta.url), "utf8");
  assert.equal(DELIVERED_SET_NAME, "l1_delivered");
  assert.match(src, /COALESCE\(signals->'benchmark'->>'set', ''\) <> 'l1_delivered'/);
});

test("the delivered runner tags its rows with that set name", () => {
  const src = readFileSync(new URL("../src/lib/benchmark/delivered-runner.ts", import.meta.url), "utf8");
  assert.match(src, /set: DELIVERED_SET_NAME/);
});
