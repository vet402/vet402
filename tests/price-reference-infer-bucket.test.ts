import { test } from "node:test";
import assert from "node:assert/strict";
import { inferUseBucket } from "@/lib/price-reference/infer-bucket";

test("s3 bucket path does not infer storage from the word bucket alone", () => {
  assert.equal(inferUseBucket("https://api.example.com/s3/bucket/list", null), null);
});

test("path with search alone does not infer web-search without query", () => {
  assert.equal(inferUseBucket("https://api.example.com/v1/capacity/search", null), null);
});

test("analytics export path alone does not infer onchain-analytics", () => {
  assert.equal(inferUseBucket("https://vendor.example/v1/analytics/export", null), null);
});

test("search and query together infer web-search", () => {
  assert.equal(
    inferUseBucket("https://api.example.com/v1/search", "run a search query"),
    "web-search",
  );
});

test("oauth token path does not infer crypto-price", () => {
  assert.equal(inferUseBucket("https://vendor.example/oauth/token", null), null);
});

test("chat path alone does not infer llm-inference", () => {
  assert.equal(inferUseBucket("https://vendor.example/v1/chat", null), null);
});

test("feed path alone does not infer news-feed", () => {
  assert.equal(inferUseBucket("https://vendor.example/v1/feed", null), null);
});