// ============================================================
// 出品 URL で貼るバッジ（2026-12-16）: record_url から出品 id を取り、同じサイトの中の送り先だけを組む。
// 決まらない出品を別の出品のバッジへ落とさないこと、外の URL へ送らないことを固定する。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  endpointIdFromRecordUrl,
  listingBadgeLocation,
  parseListingBadgeTarget,
} from "@/lib/badge/listing-badge";

const ID = "3f2b8c1a-9d4e-4b7a-8c2d-1e5f6a7b8c9d";

test("record_url の id を小文字で取る", () => {
  assert.equal(endpointIdFromRecordUrl(`https://vet402.com/observatory/e/${ID.toUpperCase()}`), ID);
  assert.equal(endpointIdFromRecordUrl(`https://vet402.com/observatory/e/${ID}?x=1`), ID);
});

test("record_url が無い・形が違うときは null（推測しない）", () => {
  for (const v of [null, undefined, "", "https://vet402.com/sellers/x", `https://vet402.com/observatory/e/${ID}extra`, "https://vet402.com/observatory/e/not-a-uuid-at-all-0000000000000000"]) {
    assert.equal(endpointIdFromRecordUrl(v as string | null | undefined), null, String(v));
  }
});

test("to は badge（既定）と record だけ", () => {
  assert.equal(parseListingBadgeTarget(null), "badge");
  assert.equal(parseListingBadgeTarget(""), "badge");
  assert.equal(parseListingBadgeTarget("badge"), "badge");
  assert.equal(parseListingBadgeTarget("record"), "record");
  assert.equal(parseListingBadgeTarget("https://evil.example"), null);
});

test("出品が決まれば既存のバッジと記録の頁へ", () => {
  assert.equal(listingBadgeLocation("badge", ID, { url: "https://a.example/x" }), `/api/badge/endpoint/${ID}.svg`);
  assert.equal(listingBadgeLocation("record", ID, { url: "https://a.example/x" }), `/observatory/e/${ID}`);
});

test("決まらなければバッジは null（その場で「まだ測っていない」）、記録は /check の頁", () => {
  assert.equal(listingBadgeLocation("badge", null, { url: "https://a.example/x" }), null);
  assert.equal(
    listingBadgeLocation("record", null, { url: "https://a.example/x?q=1&r=2", method: "POST" }),
    "/check?url=https%3A%2F%2Fa.example%2Fx%3Fq%3D1%26r%3D2&method=POST",
  );
});

test("送り先はいつも同じサイトのパス（/ で始まり // で始まらない）", () => {
  for (const loc of [
    listingBadgeLocation("badge", ID, { url: "https://evil.example/" }),
    listingBadgeLocation("record", ID, { url: "https://evil.example/" }),
    listingBadgeLocation("record", null, { url: "https://evil.example/" }),
  ]) {
    assert.ok(loc && loc.startsWith("/") && !loc.startsWith("//"), String(loc));
  }
});

test("route は check と同じ選び方（network の解釈と getCheckSellerCached）を使う", () => {
  const src = readFileSync(join(process.cwd(), "src/app/api/badge/listing/route.ts"), "utf8");
  assert.match(src, /parseListingNetworkQuery\(sp\.get\("network"\)\)/);
  assert.match(src, /getCheckSellerCached\(mcpDeps\(\)/);
  assert.match(src, /consumeIpRateLimit\(`badge-listing:/);
});
