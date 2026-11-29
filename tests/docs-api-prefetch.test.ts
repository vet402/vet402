// U9 (2026-11-29): /docs/api must not prefetch the OpenAPI files (Lighthouse measured 392 KiB for
// /openapi.yaml and 83 KiB for /openapi.json fetched by viewport prefetch on page load).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("/docs/api links to /openapi.yaml and /openapi.json without prefetch", () => {
  const src = readFileSync("src/app/docs/api/page.tsx", "utf8");
  for (const file of ["/openapi.yaml", "/openapi.json"]) {
    const at = src.indexOf(`href="${file}"`);
    assert.ok(at > 0, `${file} link`);
    const tag = src.slice(src.lastIndexOf("<TrackedLink", at), src.indexOf(">", at));
    assert.match(tag, /prefetch=\{false\}/, `${file} must not be prefetched`);
  }
});

test("TrackedLink passes prefetch through to next/link", () => {
  assert.match(readFileSync("src/components/site/TrackedLink.tsx", "utf8"), /prefetch=\{prefetch\}/);
});
