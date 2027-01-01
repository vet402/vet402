// Run: env -u DATABASE_URL npx tsx --test tests/sample-id-rebuy-skip.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { hasSampleIdPathSegment, isSampleIdPathSegment } from "@/lib/observatory/sample-id-path";
import { shouldSkipSampleIdRebuy } from "@/lib/observatory/sample-id-rebuy-skip";
import { SELLER_RETEST_REQUEST_SOURCE } from "@/lib/observatory/seller-retest-requests";

const skip = (url: string, status: number | null, source?: string | null) =>
  shouldSkipSampleIdRebuy({ resourceUrl: url, lastHttpStatusPaid: status, source });

test("400 and 404 last status skip a /test/ path", () => {
  assert.equal(skip("https://api.example/v1/test/resource", 400), true);
  assert.equal(skip("https://api.example/v1/test/resource", 404), true);
});

test("200, 402, 500, and no prior purchase do not skip", () => {
  const url = "https://api.example/sample/item";
  assert.equal(skip(url, 200), false);
  assert.equal(skip(url, 402), false);
  assert.equal(skip(url, 500), false);
  assert.equal(skip(url, null), false);
});

test("sample words only as path segments, not substrings", () => {
  assert.equal(hasSampleIdPathSegment("https://h.example/latest/news"), false);
  assert.equal(hasSampleIdPathSegment("https://h.example/testing/run"), false);
  assert.equal(hasSampleIdPathSegment("https://h.example/contest/active"), false);
  assert.equal(hasSampleIdPathSegment("https://h.example/v1/test/x"), true);
});

test("brace, colon, and encoded brace segments count", () => {
  assert.equal(isSampleIdPathSegment("test"), true);
  assert.equal(isSampleIdPathSegment("{id}"), true);
  assert.equal(isSampleIdPathSegment("%7Bid%7D"), true);
  assert.equal(isSampleIdPathSegment(":itemId"), true);
});

test("seller retest requests are never skipped", () => {
  assert.equal(
    skip("https://api.example/v1/test/x", 404, SELLER_RETEST_REQUEST_SOURCE),
    false,
  );
});

test("brace and colon segments survive URL serialization", () => {
  assert.equal(hasSampleIdPathSegment("https://h.example/v1/{id}/x"), true);
  assert.equal(hasSampleIdPathSegment("https://h.example/v1/%7Bid%7D/x"), true);
  assert.equal(hasSampleIdPathSegment("https://h.example/v1/:itemId"), true);
  assert.equal(hasSampleIdPathSegment("https://h.example/v1/users:search"), false);
});
