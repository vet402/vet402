// /blog/x402-doctor-seller-list: 相手が確かめた文のまま出ること。文を変える時は、相手にもう一度確かめてもらう。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { answerBlocksMarkdown, renderAnswerMarkdown } from "@/lib/answers/markdown";
import { ANSWER_POSTS, X402_DOCTOR_SLUG } from "@/lib/answers/posts";
import { X402_DOCTOR_BLOCKS } from "@/lib/answers/x402-doctor";

const post = ANSWER_POSTS.find((p) => p.slug === X402_DOCTOR_SLUG)!;
const md = answerBlocksMarkdown(X402_DOCTOR_BLOCKS);

test("the text is the one x402 Doctor checked", () => {
  assert.equal(post.title, "How x402 Doctor uses vet402's seller list");
  assert.equal(createHash("sha256").update(md).digest("hex"), "f2c9e8b1ae0babdfccec9730fd4d2e2081223f3ac90b6057bd2e8c5eddecbd61");
});

test("two separate reads, a dated count, and whose verdict it is", () => {
  assert.ok(md.includes("these are two separate reads"));
  assert.ok(md.includes("On 26 December 2026, 187 endpoints"));
  assert.ok(md.includes("The verdict comes from x402 Doctor's own check."));
  assert.ok(renderAnswerMarkdown(post, X402_DOCTOR_BLOCKS).includes("https://github.com/Fizzl13/x402-doctor"));
});
