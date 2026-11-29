// ============================================================
// delivery-feed カーソルの単体試験（DB なし）。
// Run: env -u DATABASE_URL npx tsx --test tests/delivery-feed-cursor.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  decodeDeliveryFeedCursor,
  encodeDeliveryFeedCursor,
  parseDeliveryFeedDelivery,
  parseDeliveryFeedLimit,
} from "@/lib/observatory/delivery-feed";

test("カーソル: マイクロ秒つき attempted_at と purchase_id の往復", () => {
  const row = {
    attemptedAt: "2026-11-20T12:00:00.123456Z",
    purchaseId: "a1b2c3d4-e5f6-4789-a012-3456789abcde",
  };
  const enc = encodeDeliveryFeedCursor(row);
  const dec = decodeDeliveryFeedCursor(enc);
  assert.deepEqual(dec, row);
});

const row = {
  attemptedAt: "2026-11-20T12:00:00.123456Z",
  purchaseId: "a1b2c3d4-e5f6-4789-a012-3456789abcde",
};

test("カーソル: 形の合わない値は null", () => {
  assert.equal(decodeDeliveryFeedCursor(""), null);
  assert.equal(decodeDeliveryFeedCursor("not-base64url!!!"), null);
  assert.equal(decodeDeliveryFeedCursor(encodeDeliveryFeedCursor({ attemptedAt: "2026-02-30T00:00:00Z", purchaseId: row.purchaseId })), null);
});

test("limit: 既定 500、1..1000", () => {
  assert.equal(parseDeliveryFeedLimit(null), 500);
  assert.equal(parseDeliveryFeedLimit("1"), 1);
  assert.equal(parseDeliveryFeedLimit("1000"), 1000);
  assert.equal(parseDeliveryFeedLimit("0"), "invalid");
  assert.equal(parseDeliveryFeedLimit("1001"), "invalid");
  assert.equal(parseDeliveryFeedLimit("10.5"), "invalid");
});

test("delivery: 省略は全部、カンマ区切り", () => {
  assert.equal(parseDeliveryFeedDelivery(null), null);
  const d = parseDeliveryFeedDelivery("delivered,no_body_observed");
  assert.ok(d instanceof Set);
  assert.equal(d?.size, 2);
  assert.equal(parseDeliveryFeedDelivery("delivered,delivered"), "invalid");
  assert.equal(parseDeliveryFeedDelivery("bogus"), "invalid");
});

test("壊し: ミリ秒に丸めると境目試験が落ちる（確認後もとに戻す）", () => {
  const orig = encodeDeliveryFeedCursor;
  const millisecondEncode = (r: { attemptedAt: string; purchaseId: string }) => {
    const ms = r.attemptedAt.replace(/\.\d+Z$/, "Z");
    return orig({ attemptedAt: ms, purchaseId: r.purchaseId });
  };
  const a = { attemptedAt: "2026-11-20T12:00:00.100000Z", purchaseId: row.purchaseId };
  const b = { attemptedAt: "2026-11-20T12:00:00.900000Z", purchaseId: "b2b2b2b2-b2b2-b2b2-b2b2-b2b2b2b2b2b2" };
  assert.notEqual(
    decodeDeliveryFeedCursor(millisecondEncode(a))?.attemptedAt,
    decodeDeliveryFeedCursor(orig(a))?.attemptedAt,
  );
  const cursorA = millisecondEncode(a);
  assert.ok(cursorA === millisecondEncode(b) || decodeDeliveryFeedCursor(cursorA)?.attemptedAt !== b.attemptedAt);
  assert.notEqual(decodeDeliveryFeedCursor(orig(b))?.attemptedAt, decodeDeliveryFeedCursor(millisecondEncode(b))?.attemptedAt);
});