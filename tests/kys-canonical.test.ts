import { test } from "node:test";
import assert from "node:assert/strict";
import { sellerRecordCanonicalJson, sellerRecordSha256 } from "@/lib/kys/canonical";

test("seller record canonical JSON: key order does not change sha256", () => {
  const a = { host: "shop.example", as_of: "2026-11-30T00:00:00.000Z", listings: { total: 1, by_network: { "eip155:8453": 1 } } };
  const b = { listings: { by_network: { "eip155:8453": 1 }, total: 1 }, as_of: "2026-11-30T00:00:00.000Z", host: "shop.example" };
  assert.equal(sellerRecordSha256(a), sellerRecordSha256(b));
  assert.equal(sellerRecordCanonicalJson(a), sellerRecordCanonicalJson(b));
});