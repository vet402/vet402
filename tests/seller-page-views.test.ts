// seller_page_views_daily — host は path から取る（props は送られない）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sellerPageViewHost } from "@/lib/site-events";

test("sellerPageViewHost: 小文字・前後空白・ポート無しに揃える", () => {
  assert.equal(sellerPageViewHost("/sellers/%20Shop.Example:443%20"), "shop.example");
  assert.equal(sellerPageViewHost("/sellers/Shop.Example:443/"), "shop.example");
  assert.equal(sellerPageViewHost("/sellers/shop.example?utm=1"), "shop.example");
});

test("sellerPageViewHost: 空・長すぎ・制御文字・静的パスは数えない", () => {
  assert.equal(sellerPageViewHost("/sellers/"), null);
  assert.equal(sellerPageViewHost("/sellers/%20%20"), null);
  assert.equal(sellerPageViewHost(`/sellers/${"a".repeat(254)}`), null);
  assert.equal(sellerPageViewHost("/sellers/bad%0Ahost"), null);
  assert.equal(sellerPageViewHost("/sellers/bad%00host"), null);
  assert.equal(sellerPageViewHost("/sellers/plan"), null);
  assert.equal(sellerPageViewHost("/sellers/fix-first"), null);
  assert.equal(sellerPageViewHost("/sellers/plan?host=shop.example"), null);
  assert.equal(sellerPageViewHost("/watch"), null);
  assert.equal(sellerPageViewHost("/x402/sellers/shop.example"), null);
});

test("privacy page: one sentence on per-host daily seller page visits", () => {
  const privacy = readFileSync(new URL("../src/app/legal/privacy/page.tsx", import.meta.url), "utf8");
  const start = privacy.indexOf("For a host on the seller list");
  assert.ok(start >= 0);
  const sentence = privacy.slice(start, privacy.indexOf("</li>", start));
  assert.match(sentence, /seller_page_views_daily/);
  assert.match(sentence, /400 days/);
  assert.doesNotMatch(sentence, /\b(we|our|us)\b/i);
  assert.doesNotMatch(sentence, /[;—–-]/);
});
