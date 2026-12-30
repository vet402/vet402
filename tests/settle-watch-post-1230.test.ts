// /blog/settle-watch-delivery: 相手が了承した文のまま出ること、外の頁は Sources だけにあること、件数の取り直しの台本。
import "./helpers/css-module-stub";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AnswerBody } from "@/components/blog/AnswerBody";
import { answerBlocksMarkdown, renderAnswerMarkdown } from "@/lib/answers/markdown";
import { ANSWER_POSTS, SETTLE_WATCH_SLUG } from "@/lib/answers/posts";
import { SETTLE_WATCH_SAMPLE as S } from "@/lib/answers/samples";
import { SETTLE_WATCH_BLOCKS } from "@/lib/answers/settle-watch";
import { contentsRow, matchHosts, rewriteSettleWatch, type FeedRow } from "../scripts/settle-watch-refresh";

const post = ANSWER_POSTS.find((p) => p.slug === SETTLE_WATCH_SLUG)!;
const md = answerBlocksMarkdown(SETTLE_WATCH_BLOCKS);
const html = renderToStaticMarkup(createElement(AnswerBody, { blocks: SETTLE_WATCH_BLOCKS }));

test("the post says who has an interest, who decided, and what the record does not show", () => {
  assert.equal(post.title, "How Settle Watch shows paid delivery beside its grade");
  for (const text of [
    "I run vet402, so I have an interest here. I suggested this data to Settle Watch first, in a public GitHub issue.",
    "Ben McAlilly, who runs Settle Watch, decided how the record appears.",
    "A matching address does not show that the content was right.",
    '"Delivered" means content came back. It does not say the content was right.',
  ]) assert.ok(md.includes(text), text);
});

test("the dated values come from one sample and the post is dated the day they were read", () => {
  for (const n of [S.oneAttemptRows, S.feedRows]) assert.ok(md.includes(n.toLocaleString("en-US")), String(n));
  assert.ok(S.matchedHosts > 0 && S.oneAttemptRows > S.feedRows / 2 && S.oneAttemptRows < S.feedRows);
  assert.ok(md.includes(`"last delivered ${S.lastDelivered}"`) && md.includes(`a delivery at ${S.matchedHosts} of the hosts that publish an address. At each one, the newest delivered purchase went to an address the seller publishes.`));
  assert.doesNotMatch(md, /had published/);
  assert.equal(post.publishedAt, S.readAt.slice(0, 10));
  assert.equal(post.dataset?.retrievedAt, S.readAt.slice(0, 10));
});

test("the body links to no other site. The pages it names are in Sources, on the page and in the Markdown", () => {
  assert.doesNotMatch(html, /<a /);
  const text = renderAnswerMarkdown(post, SETTLE_WATCH_BLOCKS);
  assert.match(readFileSync("src/app/blog/[slug]/page.tsx", "utf8"), /post\.sources\.map/);
  for (const s of post.sources!) assert.ok(s.url.startsWith("https://") && text.includes(`- [${s.label}](${s.url})`), s.url);
  assert.ok(text.includes(`Data: [${post.dataset!.name}](${post.dataset!.url}) (retrieved ${post.dataset!.retrievedAt}, CC BY 4.0).`));
});

test("the wording rules for public text", () => {
  const prose = `${md.replace(/```[\s\S]*?```/g, "")} ${post.title} ${post.description} ${post.sources!.map((s) => s.label).join(" ")}`;
  assert.doesNotMatch(prose, /\b(we|our|us)\b/i);
  assert.doesNotMatch(prose, /[—–;]|, not |\b(guarantee|insurance|audited)/i);
});

const row = (url: string, at: string, payTo: string | null): FeedRow => ({ url, paid_attempts_30d: 1, last_delivered_at_30d: at, last_delivered_pay_to_30d: payTo });
const site = (address: string, source = "site") => [{ source, address }];

test("refresh: the newest delivery of a host is compared with DNS and site addresses, never with an unsigned manifest", () => {
  const rows = [
    row("https://a.example/1", "2026-12-01T00:00:00Z", "0xOLD"),
    row("https://a.example/2", "2026-12-02T00:00:00Z", "0xAbC"),
    row("https://b.example/", "2026-12-02T00:00:00Z", "rAbC"),
    row("https://c.example/", "2026-12-02T00:00:00Z", "0x1"),
    row("https://d.example/", "2026-12-02T00:00:00Z", "0x1"),
  ];
  const got = matchHosts(rows, [
    { host: "a.example", proofs: site("0xabc", "dns") },
    { host: "b.example", proofs: site("rabc") },
    { host: "c.example", proofs: site("0x2") },
    { host: "d.example", proofs: site("0x1", "manifest") },
    { host: "e.example", proofs: site("0x1") },
  ]);
  assert.deepEqual(got.map((m) => [m.host, m.result]), [["a.example", "same"], ["b.example", "case_unknown"], ["c.example", "differs"]]);
});

test("refresh: a newest delivery without an address is a difference, even when an older one matches", () => {
  const rows = [row("https://a.example/1", "2026-12-01T00:00:00Z", "0x1"), row("https://a.example/2", "2026-12-02T00:00:00Z", null)];
  assert.deepEqual(matchHosts(rows, [{ host: "a.example", proofs: site("0x1") }]), [{ host: "a.example", paid: "", result: "differs" }]);
});

test("refresh: reads the /contents row of the seller page and stops when it is missing", () => {
  const page = (cell: string) => `<table><tr><td><code>/search</code></td><td>delivered 23 of 23 paid calls; last delivered 2026-12-29</td></tr><tr><td><code>/contents</code></td><td><a href="x">${cell}</a></td></tr></table>`;
  assert.deepEqual(contentsRow(page("delivered 1 of 1 paid call; last delivered 2026-12-28")), { counts: "1 of 1 paid call", lastDelivered: "2026-12-28" });
  assert.equal(contentsRow(page("delivered 1 of 2 paid calls; last delivered 2026-12-28")).counts, "1 of 2 paid calls");
  assert.throws(() => contentsRow(page("")), /was not found/);
});

test("refresh: rewrites its own sample and leaves the others as they were", () => {
  const src = readFileSync("src/lib/answers/samples.ts", "utf8");
  const out = rewriteSettleWatch(src, { readAt: "2027-01-02T03:04Z", feedRows: 9, oneAttemptRows: 8, lastDelivered: "2027-01-01", matchedHosts: 7 });
  for (const line of ['readAt: "2027-01-02T03:04Z"', "feedRows: 9", "oneAttemptRows: 8", 'lastDelivered: "2027-01-01"', "matchedHosts: 7"]) assert.ok(out.includes(`  ${line},`), line);
  assert.equal(rewriteSettleWatch(out, S), src);
});
