import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("legal terms page source not modified for WO-5 (owner publishes later)", () => {
  const src = readFileSync(new URL("../src/app/legal/terms/page.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(src, /Paid change notifications/i);
  assert.doesNotMatch(src, /§17/);
});