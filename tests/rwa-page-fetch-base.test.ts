import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

test("rwa 頁は x-forwarded-host と host から取得先を作らない", () => {
  const src = readFileSync(join(__dirname, "../src/app/rwa/[address]/page.tsx"), "utf8");
  const start = src.indexOf("async function fromRoute(");
  assert.ok(start >= 0, "fromRoute must exist");
  const end = src.indexOf("\n}\n", start);
  const body = src.slice(start, end > start ? end : undefined);
  assert.ok(!body.includes("x-forwarded-host"), "fromRoute must not read x-forwarded-host");
  assert.ok(!body.includes('h.get("host")'), "fromRoute must not read the host header");
  assert.ok(body.includes("SITE_URL"), "fromRoute must build the base from SITE_URL");
});
