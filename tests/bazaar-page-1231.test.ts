// /docs/bazaar の文とコード（2026-12-31）。頁の定数と .md が一致すること、公開コピーの規則、リンクを見る。
import "./helpers/css-module-stub";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderDocsMarkdown } from "@/app/docs/md/pages";
import {
  BAZAAR_AGENTKIT,
  BAZAAR_AGENTKIT_INSTALL,
  BAZAAR_CURL,
  BAZAAR_CURL_RESPONSE,
  BAZAAR_NOTES,
  BAZAAR_VET402_FIELDS,
  BAZAAR_X402,
  BAZAAR_X402_INSTALL,
} from "@/lib/docs/bazaar-page-text";

const FACILITATOR_MISREAD =
  /\b(?:set|use|configure|point)\b[\s\S]{0,80}\bvet402\b[\s\S]{0,80}\b(?:as\s+)?(?:your\s+)?(?:payment\s+)?facilitator\b|\bfacilitator\b[\s\S]{0,40}\bfor\s+payments?\b[\s\S]{0,40}\bvet402\b/gi;

test("markdown code blocks match the page constants", async () => {
  const md = await renderDocsMarkdown("bazaar");
  const blocks = (md: string) => [...md.matchAll(/```(?:\w+)?\n([\s\S]*?)\n```/g)].map((m) => m[1]!);
  assert.deepEqual(blocks(md), [
    BAZAAR_AGENTKIT_INSTALL,
    BAZAAR_AGENTKIT,
    BAZAAR_X402_INSTALL,
    BAZAAR_X402,
    BAZAAR_CURL,
    BAZAAR_CURL_RESPONSE,
  ]);
  for (const row of BAZAAR_VET402_FIELDS.rows.flat()) assert.ok(md.includes(row), row);
  for (const note of BAZAAR_NOTES) assert.ok(md.includes(note), note);
});

test("copy rules and discovery-not-facilitator wording", async () => {
  const md = await renderDocsMarkdown("bazaar");
  const prose = md.replace(/```[\s\S]*?```/g, "");
  assert.ok(md.length / 3.3 <= 1_200, String(md.length / 3.3));
  assert.doesNotMatch(prose, /—|;|, not |\b(?:we|our|us|guarantee\w*|insur\w*|audited)\b/i);
  assert.doesNotMatch(prose, /\b(?:only|every|always|never|daily)\b/i, "absolute wording in prose");
  assert.doesNotMatch(prose, FACILITATOR_MISREAD, "vet402 as payment facilitator");
  assert.match(prose, /\/verify|\/settle/i);
  assert.match(prose, /\/api\/v1\/check/i);
});

test("the page is linked from /docs, /docs/sdk.md and llms.txt", async () => {
  assert.ok((await renderDocsMarkdown("index")).includes("https://vet402.com/docs/bazaar"));
  assert.ok((await renderDocsMarkdown("sdk")).includes("/docs/bazaar.md"));
  const llms = readFileSync("public/llms.txt", "utf8");
  assert.ok(llms.includes("https://vet402.com/docs/bazaar.md"));
});