// HISTOR の記事（/blog/histor-mcp-tool-changes）。作者が了承した文と 1 字も違わない事と、本文の中のリンクを確かめる。
import "./helpers/css-module-stub";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AnswerBody } from "@/components/blog/AnswerBody";
import { HISTOR_BLOCKS } from "@/lib/answers/histor";
import { answerBlocksMarkdown } from "@/lib/answers/markdown";
import { inlineParts } from "@/lib/answers/types";

const md = answerBlocksMarkdown(HISTOR_BLOCKS);
const html = renderToStaticMarkup(createElement(AnswerBody, { blocks: HISTOR_BLOCKS }));

test("the text is the one the author of HISTOR approved, to the character", () => {
  assert.equal(createHash("sha256").update(md).digest("hex"), "9ecb453772c393d03ba7239262fb79dd0d0d211e339ab59197e0f53701c3bfd3");
  assert.ok(md.includes("Both records read WARN as of December 31, 2026."));
});

test("each link in the text is a link on the page, and no Markdown is left over", () => {
  const links = [...md.matchAll(/\[([^\]]+)\]\((https:[^)]+)\)/g)];
  assert.equal(links.length, 4);
  assert.equal(html.match(/<a /g)?.length, 4);
  for (const [, label, url] of links) {
    const inner = label!.replace(/`([^`]+)`/g, "<code>$1</code>");
    assert.ok(html.includes(`<a href="${url!.replace("https://vet402.com", "")}" class="doc-link relative py-4">${inner}</a>`), label);
  }
  assert.doesNotMatch(html.replace(/<[^>]+>/g, ""), /\]\(|`/);
  assert.ok(html.includes("<code>https://vet402.com/api/v1/check?url=</code>"));
});

test("a labelled link is split from the words around it, and other brackets stay text", () => {
  assert.deepEqual(inlineParts("See [the `a` page](https://a.example/b), then [c] (d)."), [
    { kind: "text", text: "See " },
    { kind: "link", text: "the `a` page", href: "https://a.example/b" },
    { kind: "text", text: ", then [c] (d)." },
  ]);
});
