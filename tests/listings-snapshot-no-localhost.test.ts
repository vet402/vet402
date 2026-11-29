// ============================================================
// data/listings/* は掲載先へ出す下書き。手元の開発用 URL（localhost・127.0.0.1）を載せない（U12 ⑤ の残り・2026-11-30）。
// 公開の openapi は #251 で https://vet402.com だけになった。下書きも同じにする。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LISTING_OUTPUT_PATHS } from "@/lib/listings/generate-from-openapi";

test("listing drafts name no localhost or 127.0.0.1 URL", () => {
  for (const rel of Object.values(LISTING_OUTPUT_PATHS)) {
    const text = readFileSync(join(process.cwd(), rel), "utf8");
    assert.doesNotMatch(text, /\/\/(localhost|127\.0\.0\.1)\b/i, rel);
  }
});

test("the openapi listing draft lists only the production server", () => {
  const spec = JSON.parse(readFileSync(join(process.cwd(), LISTING_OUTPUT_PATHS.openapi), "utf8")) as {
    servers?: { url: string }[];
  };
  assert.deepEqual(
    (spec.servers ?? []).map((s) => s.url),
    ["https://vet402.com"],
  );
});
