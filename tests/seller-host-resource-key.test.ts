// sellerHostResourceKeyWhere の前置パターンは census ホストと同じ規則（ポート付き resource_key 含む）。
import assert from "node:assert/strict";
import { test } from "node:test";
import { sellerHostOf, sellerHostOfResourceKey } from "@/lib/sellers/host";

test("census ホスト: ポート付き resource_key の先頭セグメントからポートを落とす", () => {
  assert.equal(sellerHostOfResourceKey("api.verigrace.com:4449/v1"), "api.verigrace.com");
  assert.equal(sellerHostOfResourceKey("shop.example/route"), "shop.example");
  assert.equal(sellerHostOf("Shop.Example:4449"), "shop.example");
  assert.equal(sellerHostOfResourceKey("sub.shop.example/x"), "sub.shop.example");
});