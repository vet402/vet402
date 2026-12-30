// ============================================================
// delivered_on_network の単体（DB なし）。
// Run: env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/unlisted-delivery.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { networkUnmatchedDeliveredFields, networkUnmatchedDeliveredNote } from "@/lib/answer/delivered-on-network";

test("read_unavailable は null と混ぜない", async () => {
  const fields = await networkUnmatchedDeliveredFields("a".repeat(64), "celo", async () => ({ read_unavailable: true }));
  assert.deepEqual(fields.delivered_on_network, { read_unavailable: true });
  assert.equal(fields.note, null);
});

test("note は届いた行の日付だけ載せる", () => {
  const note = networkUnmatchedDeliveredNote({
    delivered_date: "2026-01-15",
    pay_to: "0x" + "1".repeat(40),
    amount: null,
    tx_hash: "0x" + "2".repeat(64),
    explorer_url: null,
    record_url: "https://vet402.com/observatory/e/x",
  });
  assert.match(note, /2026-01-15/);
  assert.doesNotMatch(note, /\bwe\b/i);
});