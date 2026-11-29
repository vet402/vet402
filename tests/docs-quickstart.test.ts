// U9a: /docs/api と /docs/mcp の H1 直下 QuickStart。README と同じ curl・TS・MCP 文字。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  QUICKSTART_BLURB,
  QUICKSTART_CURL,
  QUICKSTART_MCP,
  QUICKSTART_NPM,
  QUICKSTART_TYPESCRIPT,
} from "@/lib/docs/quickstart-snippets";

const ROOT = process.cwd();

function read(rel: string): string {
  return readFileSync(join(ROOT, rel), "utf8");
}

const FORBIDDEN = /\b(certified|guaranteed|safe)\b/i;
const WE_OUR = /\b(we|our|us)\b/i;
const EM_DASH = /—|–/;
const SEMICOLON = /;/;

function assertPublicProse(text: string, where: string) {
  assert.doesNotMatch(text, FORBIDDEN, `${where}: forbidden marketing`);
  assert.doesNotMatch(text, WE_OUR, `${where}: we/our/us`);
  assert.doesNotMatch(text, EM_DASH, `${where}: em-dash`);
  assert.doesNotMatch(text, SEMICOLON, `${where}: semicolon`);
}

/** First ```lang … ``` block in `after`. */
function firstFence(after: string, lang: string): string {
  const open = "```" + lang;
  const i = after.indexOf(open);
  assert.ok(i >= 0, `missing ${open}`);
  const start = after.indexOf("\n", i) + 1;
  const end = after.indexOf("```", start);
  assert.ok(end > start, `unclosed ${open}`);
  return after.slice(start, end).replace(/\n$/, "");
}

test("docs/api and /docs/mcp render QuickStart below H1", () => {
  const api = read("src/app/docs/api/page.tsx");
  const mcp = read("src/app/docs/mcp/page.tsx");
  assert.match(api, /page-title[\s\S]*<QuickStart/);
  assert.match(mcp, /page-title[\s\S]*<QuickStart/);
});

test("quickstart snippets match README.md", () => {
  const readme = read("README.md");
  const try30 = readme.slice(readme.indexOf("## Try in 30 seconds"));
  const bashBlocks = [...try30.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1].trim());
  const curl = bashBlocks.find((b) => b.startsWith("curl -sL"));
  assert.ok(curl, "README curl");
  assert.equal(QUICKSTART_CURL, curl);

  const fromCode = readme.slice(readme.indexOf("**Check from code before paying:**"));
  assert.equal(QUICKSTART_NPM, firstFence(fromCode, "bash").trim());
  assert.equal(QUICKSTART_TYPESCRIPT, firstFence(fromCode.slice(fromCode.indexOf("npm install")), "typescript"));

  const mcp = readme.slice(readme.indexOf("**Add it to your agent as an MCP server**"));
  assert.equal(QUICKSTART_MCP, firstFence(mcp, "json").trim());
});

test("QuickStart public prose avoids forbidden wording", () => {
  const qs = read("src/components/docs/QuickStart.tsx");
  assert.match(qs, /Quickstart/);
  assert.match(qs, /QUICKSTART_BLURB/);
  assertPublicProse(QUICKSTART_BLURB, "blurb");
  const labels = [
    "curl check an example x402 URL",
    "npm install vet402 and check from code",
    "MCP server config",
  ];
  for (const label of labels) {
    assert.ok(qs.includes(label), label);
    assertPublicProse(label, label);
  }
});
test("U12: Quickstart snippets wrap inside their box (no line cut at 1280 wide), copy text unchanged", () => {
  const qs = read("src/components/docs/QuickStart.tsx");
  const blocks = qs.match(/<CodeBlock[\s\S]*?\/>/g) ?? [];
  assert.equal(blocks.length, 3);
  for (const b of blocks) assert.match(b, /\bwrap\b/, b);
  const cb = read("src/components/docs/CodeBlock.tsx");
  assert.match(cb, /wrap \? "whitespace-pre-wrap \[overflow-wrap:anywhere\]" : ""/);
  assert.match(cb, /wrap = false/, "other code blocks keep sideways scroll by default");
  assert.match(cb, /writeText\(code\)/, "the copied text is the code itself");
});
