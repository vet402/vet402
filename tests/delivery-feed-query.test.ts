// delivery-feed の問い合わせ案内と next_url（DB なし）。
// Run: env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/delivery-feed-query.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import {
  buildDeliveryFeedNextUrl,
  deliveryFeedQueryGuess,
  encodeDeliveryFeedCursor,
} from "@/lib/observatory/delivery-feed";

test("deliveryFeedQueryGuess: 頁送りの別名", () => {
  assert.equal(deliveryFeedQueryGuess("cursor"), "after");
  assert.equal(deliveryFeedQueryGuess("page_token"), "after");
  assert.equal(deliveryFeedQueryGuess("starting_after"), "after");
  assert.equal(deliveryFeedQueryGuess("next"), "after");
  assert.equal(deliveryFeedQueryGuess("page_size"), "limit");
  assert.equal(deliveryFeedQueryGuess("per_page"), "limit");
  assert.equal(deliveryFeedQueryGuess("days"), null);
});

test("buildDeliveryFeedNextUrl: limit と delivery を引き継ぐ", () => {
  const next = encodeDeliveryFeedCursor({
    attemptedAt: "2026-11-20T12:00:00.000000Z",
    purchaseId: "a1b2c3d4-e5f6-4789-a012-3456789abcde",
  });
  const url = buildDeliveryFeedNextUrl({
    next,
    limit: 25,
    delivery: new Set(["delivered", "not_established"]),
  });
  assert.ok(url?.includes("after="));
  assert.ok(url?.includes("limit=25"));
  assert.ok(url?.includes("delivery=delivered%2Cnot_established") || url?.includes("delivery=not_established%2Cdelivered"));
  assert.equal(buildDeliveryFeedNextUrl({ next: null, limit: 25, delivery: null }), null);
});

test("GET delivery-feed: cursor は 400 で did_you_mean after", async () => {
  const { GET } = await import("@/app/api/v1/observatory/delivery-feed/route");
  const res = await GET(
    new NextRequest("https://vet402.com/api/v1/observatory/delivery-feed?cursor=x", {
      headers: { "x-forwarded-for": "198.18.9.1" },
    }),
  );
  assert.equal(res.status, 400);
  const body = (await res.json()) as { not_read?: { name: string; did_you_mean: string | null }[] };
  assert.deepEqual(body.not_read, [{ name: "cursor", did_you_mean: "after" }]);
});
