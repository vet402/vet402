// r12-left: two sticking points from the first-time AI walkthrough (2026-12-31).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { doubleEncodedUrlCheck } from "@/lib/api/check-double-encoded-url";
import { handleCheck } from "@/lib/api/check-handler";
import { findJobPath } from "@/lib/home/find-job-path";
import type { McpDeps } from "@/lib/mcp/tools";

delete process.env.DATABASE_URL;

test("home job chips link to /find/<job> without JavaScript", () => {
  assert.equal(findJobPath("news"), "/find/news");
  assert.equal(findJobPath("web search"), "/find/web-search");
  const src = readFileSync("src/components/site/home/HomeTryJob.tsx", "utf8");
  assert.match(src, /href=\{findJobPath\(job\)\}/);
  assert.match(src, /href=\{findJobPath\(name\)\}/);
  // A chip must not read its find page until someone opens it.
  assert.equal(src.match(/href=\{findJobPath\((?:job|name)\)\}\s+prefetch=\{false\}/g)?.length, 2);
  assert.doesNotMatch(src, /<button[^>]*className=\{s\.chip\}/);
});

test("double-encoded check url answers invalid_url, do_not_pay, and a once-encoded check URL", async () => {
  const seller = "https://news.halowerk.com/news";
  const twice = encodeURIComponent(encodeURIComponent(seller));
  const hint = doubleEncodedUrlCheck(decodeURIComponent(twice), "POST");
  assert.ok(hint);
  assert.equal(hint!.decodedUrl, seller);
  const res = await handleCheck(
    new Request(`https://vet402.com/api/v1/check?url=${twice}&method=POST`),
    {} as McpDeps,
    { completeUrl: true },
  );
  assert.equal(res.status, 400);
  const body = (await res.json()) as {
    error: string;
    message: string;
    corrected_check_url: string;
    summary: { do: string; answer: string };
  };
  assert.equal(body.error, "invalid_url");
  assert.equal(body.message, "url is encoded twice");
  assert.equal(body.summary.do, "do_not_pay");
  assert.equal(body.summary.answer, "url is encoded twice");
  assert.equal(body.corrected_check_url, "https://vet402.com/api/v1/check?url=https%3A%2F%2Fnews.halowerk.com%2Fnews&method=POST");
  // Other bad values keep the usual refusal.
  for (const bad of ["news", "http%3A%2F%2Fnews.halowerk.com", "%E0%A4%A"]) assert.equal(doubleEncodedUrlCheck(bad, null), null, bad);
});

test("a url encoded once does not get the encoded-twice answer", async () => {
  assert.equal(doubleEncodedUrlCheck("https://news.halowerk.com/news", null), null);
  assert.equal(doubleEncodedUrlCheck("https://news.halowerk.com/a%2Fb?q=https%3A%2F%2Fx.example", null), null);
});
