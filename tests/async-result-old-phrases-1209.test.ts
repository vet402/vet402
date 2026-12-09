// 2026-12-09 監査 4 回目: 「数えない」の文を足しても、前の「数える」の文が同じ段落に残ると矛盾する（規約・methodology で起きた）。
// 202 の 404・410・expired を売り手の失敗に数える、と読める古い文が公開の面に残っていないことを確かめる。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..");
const SURFACES = [
  "src/app/legal/terms/page.tsx",
  "src/app/observatory/methodology/page.tsx",
  "src/app/how-verdicts-work/page.tsx",
  "src/app/api/v1/observatory/state/route.ts",
  "src/lib/decision/rules-text.ts",
  "src/lib/decision/reason-codes.ts",
  "src/lib/sellers/fix-modes.ts",
  "src/lib/x402/statistics-sections.ts",
  "docs/openapi.yaml",
  "data/listings/openapi.json",
  "public/llms-full-prose.txt",
  "packages/mcp-server/src/rules-text.generated.ts",
  "packages/mcp-server/dist/rules-text.generated.js",
];
const OLD = [
  /or was a <code>404<\/code> or <code>410<\/code>, can count/,
  /a <code>gone<\/code> or <code>failed<\/code>\{" "\}\s*that is final/,
  /cancelled or expired/,
  /or was a 404 or 410, is a failure/,
  /vet402 does not fetch the result later/,
  /A single 404 or 410, or one that came before vet402 saw the job processing/,
];

test("202 の gone・expired を売り手の失敗に数えると読める古い文が、公開の面に残っていない", () => {
  for (const f of SURFACES) {
    const t = readFileSync(join(ROOT, f), "utf8");
    for (const re of OLD) assert.equal(re.test(t), false, `${f}: ${re}`);
  }
});
