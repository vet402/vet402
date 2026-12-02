// 2026-12-02 U13 UI/UX rescoring leftovers: layout fold, em-dash policy, /decisions we|us, seller OGP bytes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EFFECT_LABEL, REASON_CODES } from "@/lib/decision/reason-codes";
import { buildSellerOgCopy } from "@/lib/og/seller-og";
import { scanSource } from "./public-copy-impl-notes.test.js";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

/** Strip block/line comments so implementation notes are not counted as page copy. */
function stripTsComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\n)\s*\/\/.*(?=\n|$)/g, "\n");
}

const EMDASH = /[\u2014\u2013]/;

test("/docs/mcp folds long sections to stay within the 390px height budget", () => {
  const mcp = read("src/app/docs/mcp/page.tsx");
  const tryChat = read("src/components/docs/TryInChat.tsx");
  assert.match(mcp, /space-y-6/);
  assert.match(mcp, /page-title mt-6/);
  assert.doesNotMatch(mcp, /id="tool-refusal"/);
  assert.match(mcp, /MCP_REFUSED_SECTION/);
  assert.match(mcp, /FAQ \(\{faq\.length\}\)/);
  // 2026-12-03: the example prompts are the first-call step, so they stay open.
  assert.doesNotMatch(tryChat, /<details/);
  assert.match(mcp, /Tool reference and example call/);
});

test("/observatory/state trims duplicate vertical rhythm on mobile", () => {
  const page = read("src/app/observatory/state/page.tsx");
  assert.match(page, /page-title mt-6/);
  assert.match(page, /grid gap-4/);
  assert.match(page, /mt-6 flex flex-col/);
});

test("/docs/api em-dash inventory: prose is none; machine marks stay pinned", () => {
  const noneCount = REASON_CODES.filter((r) => r.effect === "none").length;
  assert.equal(EFFECT_LABEL.none, "—");
  assert.ok(noneCount > 0);

  const apiRest = stripTsComments(read("src/components/docs/ApiDocsRest.tsx"));
  assert.equal(EMDASH.test(apiRest), false, "prose em-dash in ApiDocsRest");

  const page = stripTsComments(read("src/app/docs/api/page.tsx"));
  assert.equal(EMDASH.test(page), false);

  const data = read("src/lib/docs/api-endpoints-data.tsx");
  const signed = [
    "vet402.com — verified payee registration",
    "vet402.com — agent passport registration",
  ];
  for (const s of signed) {
    assert.ok(data.includes(s), s);
  }
});

test("/decisions visible copy has no we or us in prose", () => {
  const rel = "src/app/decisions/page.tsx";
  const hits = scanSource(read(rel), rel).filter((h) => h.term === "we" || h.term === "us");
  assert.deepEqual(hits, []);
});

test("delivered seller OGP copy differs by host even when the image URL hash matches", () => {
  const a = buildSellerOgCopy({
    host: "2s.io",
    latestCountedDelivered: true,
    lastDeliveredDate: "2026-11-15",
  });
  const b = buildSellerOgCopy({
    host: "1gateway.dev",
    latestCountedDelivered: true,
    lastDeliveredDate: "2026-11-15",
  });
  assert.notEqual(a.title, b.title);
  assert.ok(a.includesHost && b.includesHost);
  const undelivered = buildSellerOgCopy({
    host: "2s.io",
    latestCountedDelivered: false,
    lastDeliveredDate: null,
  });
  assert.equal(undelivered.includesHost, false);
});