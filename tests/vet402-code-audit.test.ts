// vet402 seller code audit: public docs and fix-first mention. No network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { FixFirstPreview } from "@/components/site/sellers/FixFirstPreview";
import { buildSellerBoard } from "@/lib/sellers/board";
test("docs/seller-ci documents npx vet402 audit", () => {
  const doc = readFileSync("docs/seller-ci.md", "utf8");
  assert.match(doc, /npx vet402 audit <path>/);
  assert.match(doc, /--sarif/);
  assert.match(doc, /upload-sarif/);
  assert.match(doc, /audit_seller_code/);
  assert.doesNotMatch(doc, /\b(we|our|us)\b/i);
});

test("fix-first preview mentions npx vet402 audit without we/our/us", () => {
  const board = buildSellerBoard([], [], "2026-12-18T00:00:00.000Z");
  const html = renderToStaticMarkup(FixFirstPreview({ board }));
  assert.match(html, /npx vet402 audit/);
  assert.doesNotMatch(html, /\b(we|our|us)\b/i);
});

test("mcp-server registers audit_seller_code and not on hosted site mcp", () => {
  const local = readFileSync("packages/mcp-server/src/index.ts", "utf8");
  assert.match(local, /"audit_seller_code"/);
  const hosted = readFileSync("src/lib/mcp/tools.ts", "utf8");
  assert.doesNotMatch(hosted, /audit_seller_code/);
});