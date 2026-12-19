// T-1003b: outbound webhooks send the new header beside the old one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("X-Vet402-Signature は Vouch-Signature と同じ signature を送る", () => {
  const src = readFileSync("src/lib/webhooks.ts", "utf8");
  const start = src.indexOf("const headers = {");
  assert.ok(start >= 0, "delivery headers object is missing");
  const block = src.slice(start, start + 320);
  assert.match(block, /"Vouch-Signature": signature,/);
  assert.match(block, /"X-Vet402-Signature": signature,/);
});

test("署名関数は t と本文だけを HMAC し、ヘッダ名は入れない", () => {
  const src = readFileSync("src/lib/webhooks.ts", "utf8");
  const start = src.indexOf("export function signWebhookPayload");
  const end = src.indexOf("export function verifyWebhookSignature");
  assert.ok(start >= 0 && end > start);
  const fn = src.slice(start, end);
  assert.match(fn, /\$\{timestampSec\}\.\$\{body\}/);
  assert.equal(fn.includes("X-Vet402-Signature"), false);
  assert.equal(fn.includes("Vouch-Signature"), false);
});

test("docs は Vouch-Signature の廃止日（K-10: 2027-06-30）を書く", () => {
  const src = readFileSync("src/components/docs/ApiDocsRest.tsx", "utf8");
  assert.match(src, /Vouch-Signature will be removed on June 30, 2027\./);
});
