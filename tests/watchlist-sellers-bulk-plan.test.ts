// P1（2026-12-13）: 売り手の一括登録の前処理（正規化・不正・重複・登録済み）。DB を使わない。
import { test } from "node:test";
import assert from "node:assert/strict";
import { planBulkSellerTargets, BULK_SELLER_WATCH_MAX } from "@/lib/watchlist";

test("一括登録の前処理: 正規化し、不正・リクエスト内の重複・登録済みを先に分け、順番を保つ", () => {
  const plan = planBulkSellerTargets(
    ["https://A.example/api?q=1", "a.example", "not a host", "b.example", "c.example"],
    new Set(["b.example"]),
  );
  assert.deepEqual(
    plan.map((p) => [p.host, p.pre]),
    [
      ["a.example", null],
      ["a.example", "duplicate_in_request"],
      [null, "invalid_host"],
      ["b.example", "already_watched"],
      ["c.example", null],
    ],
  );
});

test("一括登録の上限は 1 回 100 件", () => {
  assert.equal(BULK_SELLER_WATCH_MAX, 100);
});

test("一括登録の入力: URL・resource key・ポートつき・大文字から host を取り、壊れた URL は不正にする", async () => {
  const { bulkInputToHost } = await import("@/lib/watchlist");
  const plan = planBulkSellerTargets(
    ["https://Api.Seller.example:8443/v1/x?y=1", "seller.example/v1/paid", "SELLER2.example", "https://", "ftp://x.example/a"],
    new Set(),
  );
  assert.deepEqual(plan.map((p) => p.host), ["api.seller.example", "seller.example", "seller2.example", null, null]);
  assert.equal(bulkInputToHost("https://a.example/path"), "a.example");
});
