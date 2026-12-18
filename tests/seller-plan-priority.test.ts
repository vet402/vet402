// 売り手枠の host は、測り直しの目録の並びより先に取る。枠が無いときは今の順のまま。
import { test } from "node:test";
import assert from "node:assert/strict";
import { pendingSellerRetestRequests } from "@/lib/observatory/seller-retest";
import type { SellerRetestRequest } from "@/lib/observatory/seller-retest-requests";

const HOST = "shop.example";
const OTHER = "other.example";

function row(id: string, sellerDomain: string): SellerRetestRequest {
  return {
    id,
    requestedOn: "2026-12-12",
    sellerDomain,
    url: `https://${sellerDomain}/`,
    method: "GET",
    network: "eip155:8453",
    payTo: "0x1111111111111111111111111111111111111111",
    expiresOn: "2027-01-12",
  };
}

test("a remeasure request for a host with a seller plan is taken ahead of the catalog order", () => {
  const catalog = [row("first", "alpha.example"), row("second", OTHER), row("third", HOST)];
  const plain = pendingSellerRetestRequests(catalog, new Set(), "2026-12-12", new Set(), 1);
  assert.equal(plain[0]?.id, "first");
  const priority = pendingSellerRetestRequests(catalog, new Set(), "2026-12-12", new Set(), 1, new Set([HOST]));
  assert.equal(priority[0]?.id, "third");
  assert.equal(priority[0]?.sellerDomain, HOST);
  const both = pendingSellerRetestRequests(catalog, new Set(), "2026-12-12", new Set(), 3, new Set([HOST]));
  assert.deepEqual(both.map((item) => item.id), ["third", "first", "second"]);
});
