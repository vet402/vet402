// 2026-11-29 SEO: /faq, /impact and /docs/api had impressions and 0 clicks in the GSC week of 2026-11-23.
// GSC state has no per-page queries, so the change is limited to how the result reads: a title that says
// what the page answers and a snippet that leads with it. Lengths fit what a result shows.
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { FAQ_OG_DESCRIPTION, FAQ_OG_TITLE } from "@/lib/og/faq-copy";
import { IMPACT_OG_DESCRIPTION, IMPACT_OG_TITLE } from "@/lib/og/impact-copy";
import { DOCS_API_OG_DESCRIPTION, DOCS_API_OG_TITLE } from "@/lib/og/docs-copy";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

const ROWS: [string, string, string][] = [
  ["/faq", FAQ_OG_TITLE, FAQ_OG_DESCRIPTION],
  ["/impact", IMPACT_OG_TITLE, IMPACT_OG_DESCRIPTION],
  ["/docs/api", DOCS_API_OG_TITLE, DOCS_API_OG_DESCRIPTION],
];

test("the rendered <title> with the layout suffix fits 60 characters, and snippets fit 160", () => {
  const template = read("src/app/layout.tsx").match(/template: "(%s[^"]*)"/)?.[1];
  assert.ok(template, "layout title template");
  for (const [path, title, description] of ROWS) {
    const rendered = template!.replace("%s", title);
    assert.ok(rendered.length <= 60, `${path} title ${rendered.length}: ${rendered}`);
    assert.ok(description.length <= 160, `${path} description ${description.length}`);
    assert.ok(/x402/i.test(title), `${path} title names x402`);
  }
});

test("the snippets follow public English rules", () => {
  for (const [path, title, description] of ROWS) {
    for (const t of [title, description]) {
      assert.equal(/\b(we|our|us)\b/i.test(t), false, path);
      assert.equal(/[;—–]/.test(t), false, path);
      assert.doesNotMatch(t, /\b(certified|guaranteed|safe)\b/i, path);
    }
  }
});

test("the /docs/api snippet leads with checking a seller and names the keyless check", () => {
  assert.match(DOCS_API_OG_DESCRIPTION, /^Check an x402 seller before an agent pays/);
  assert.match(DOCS_API_OG_DESCRIPTION, /GET \/api\/v1\/check\?url=/);
});
