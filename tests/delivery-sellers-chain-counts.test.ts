// chain-counts: 払ったチェーンごとに sellers.json の行を分ける（DB なし）。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canonicalFeedPurchaseChain,
  deliveryFeedRowPriceUsd,
  feedRowChainKeys,
  groupFeedWindowRows,
  lastDeliveredPurchaseOf,
  paginateDeliveryFeedRows,
  type DeliveryFeedRow,
} from "@/lib/delivery/sellers-feed";
import { lookupBazaarDeliveryInSnapshot } from "@/lib/delivery/bazaar-read";
import { compareFeedRows, decodeFeedCursor } from "@/lib/delivery/sellers-feed-query";
import { SIGNED_STATUSES } from "@/lib/decision/seller-facts";

test("canonicalFeedPurchaseChain merges legacy spellings", () => {
  assert.equal(canonicalFeedPurchaseChain("base"), canonicalFeedPurchaseChain("eip155:8453"));
  assert.equal(canonicalFeedPurchaseChain("eip155:8453"), "eip155:8453");
});

test("feedRowChainKeys lists each paid chain with signed purchases", () => {
  const rows = [
    { status: "settled", purchase_network: "eip155:8453" },
    { status: "settled", purchase_network: "eip155:42220" },
    { status: "request_error", purchase_network: "xrpl:0" },
  ];
  assert.deepEqual(feedRowChainKeys(rows), ["eip155:42220", "eip155:8453"]);
});

test("grouped window rows: chain split preserves paid_attempts total", () => {
  const flat = [
    {
      endpoint_id: "ep-1",
      resource_url: "https://multi.example/api",
      method: "GET",
      network: "eip155:8453",
      source: "cdp_bazaar",
      attempted_at: "2026-12-20T00:00:00.000Z",
      status: "settled",
      purchase_network: "eip155:8453",
      http_status_paid: 200,
      payload_non_empty: true,
      tx_hash: "0x1",
      pay_to: "0xabc",
    },
    {
      endpoint_id: "ep-1",
      resource_url: "https://multi.example/api",
      method: "GET",
      network: "eip155:8453",
      source: "cdp_bazaar",
      attempted_at: "2026-12-19T00:00:00.000Z",
      status: "settled",
      purchase_network: "eip155:42220",
      http_status_paid: 200,
      payload_non_empty: true,
      tx_hash: "0x2",
      pay_to: "0xdef",
    },
    {
      endpoint_id: "ep-1",
      resource_url: "https://multi.example/api",
      method: "GET",
      network: "eip155:8453",
      source: "cdp_bazaar",
      attempted_at: "2026-12-18T00:00:00.000Z",
      status: "settled",
      purchase_network: "stellar:pubnet",
      http_status_paid: 200,
      payload_non_empty: true,
      tx_hash: "stellar1",
      pay_to: "GABC",
    },
  ];
  const { byEp } = groupFeedWindowRows(flat);
  const ep = byEp.get("ep-1")!;
  const chains = feedRowChainKeys(ep.purchases);
  assert.equal(chains.length, 3);
  let paid = 0;
  for (const c of chains) {
    const subset = ep.purchases.filter((r) => {
      if (!SIGNED_STATUSES.has(String(r.status))) return false;
      const net = canonicalFeedPurchaseChain(String(r.purchase_network));
      return net === c;
    });
    paid += subset.length;
  }
  assert.equal(paid, 3);
});

function mockRows(): DeliveryFeedRow[] {
  const base = {
    endpoint_id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    url: "https://bazaar.example/r",
    method: "GET",
    listed_in: "bazaar" as const,
    price_usd: 0.01,
    bazaar_payers_30d: 1,
    settled_not_delivered_30d: 0,
    last_delivered_pay_to_30d: null,
    last_delivered_tx_30d: null,
    record_url: "https://vet402.com/observatory/e/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    host: "bazaar.example",
    policy_allows: [],
    listing_network: "eip155:8453",
    window_purchase_networks: ["eip155:8453", "eip155:42220"],
  };
  return [
    { ...base, network: "eip155:8453", paid_attempts_30d: 1, delivered_30d: 1, last_attempt_at_30d: "2026-11-01T00:00:00.000Z", last_delivered_at_30d: "2026-11-01T00:00:00.000Z", last_delivered_network_30d: "eip155:8453" },
    { ...base, network: "eip155:42220", paid_attempts_30d: 9, delivered_30d: 1, last_attempt_at_30d: "2026-12-20T00:00:00.000Z", last_delivered_at_30d: "2026-12-20T00:00:00.000Z", last_delivered_network_30d: "eip155:42220" },
  ];
}

test("bazaar annotate index: no networkHint picks listing chain row, else latest attempt", () => {
  const snap = { as_of: "2026-12-26T00:00:00.000Z", rows: mockRows() };
  const hit = lookupBazaarDeliveryInSnapshot(snap, "https://bazaar.example/r", "GET");
  assert.ok(hit?.delivery);
  assert.equal(hit!.delivery!.paidAttempts30d, 1);
  assert.equal(hit!.delivery!.network, "eip155:8453");
  const hinted = lookupBazaarDeliveryInSnapshot(snap, "https://bazaar.example/r", "GET", "eip155:42220");
  assert.equal(hinted!.delivery!.paidAttempts30d, 9);
  assert.equal(hinted!.delivery!.network, "eip155:42220");
});

test("pagination cursor walks one row per url+method+paid network", () => {
  const rows = [...mockRows()].sort((a, b) => compareFeedRows(a, b));
  const seen = new Set<string>();
  let cursor: Parameters<typeof paginateDeliveryFeedRows>[1] = null;
  for (let i = 0; i < 10; i++) {
    const { page, next_cursor } = paginateDeliveryFeedRows(rows, cursor, 1);
    if (page.length === 0) break;
    const r = page[0]!;
    const key = `${r.url}\0${r.method}\0${r.network ?? ""}`;
    assert.ok(!seen.has(key));
    seen.add(key);
    const decoded = next_cursor ? decodeFeedCursor(next_cursor) : null;
    cursor = decoded && decoded !== "invalid" ? decoded : null;
    if (!next_cursor) break;
  }
  assert.equal(seen.size, 2);
});

test("case-only chain spellings stay on separate rows without double counting", () => {
  const flat = [
    {
      endpoint_id: "ep-acme",
      resource_url: "https://acme.example/api",
      method: "GET",
      network: "eip155:8453",
      source: "cdp_bazaar",
      attempted_at: "2026-12-20T00:00:00.000Z",
      status: "settled",
      purchase_network: "Acme:1",
      http_status_paid: 200,
      payload_non_empty: true,
      tx_hash: "0xa1",
      pay_to: "0x1",
    },
    {
      endpoint_id: "ep-acme",
      resource_url: "https://acme.example/api",
      method: "GET",
      network: "eip155:8453",
      source: "cdp_bazaar",
      attempted_at: "2026-12-19T00:00:00.000Z",
      status: "settled",
      purchase_network: "acme:1",
      http_status_paid: 200,
      payload_non_empty: true,
      tx_hash: "0xa2",
      pay_to: "0x2",
    },
  ];
  const { byEp } = groupFeedWindowRows(flat);
  const chains = feedRowChainKeys(byEp.get("ep-acme")!.purchases);
  assert.equal(chains.length, 2);
  let paid = 0;
  for (const c of chains) {
    const subset = byEp.get("ep-acme")!.purchases.filter((r) => {
      if (!SIGNED_STATUSES.has(String(r.status))) return false;
      const net = canonicalFeedPurchaseChain(r.purchase_network == null ? null : String(r.purchase_network));
      return net === c;
    });
    paid += subset.length;
  }
  assert.equal(paid, 2);
});

test("deliveryFeedRowPriceUsd is the catalog price on the listing paid chain only", () => {
  const amount = "7000";
  const asset = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
  const listing = "eip155:8453";
  const onListing = deliveryFeedRowPriceUsd(listing, listing, amount, asset, listing);
  const onCelo = deliveryFeedRowPriceUsd("eip155:42220", listing, amount, asset, listing);
  assert.ok(onListing !== null);
  assert.equal(onCelo, null);
});

test("signed purchase without purchase_network does not count on the listing chain row", () => {
  const flat = [
    {
      endpoint_id: "ep-null",
      resource_url: "https://null-chain.example/api",
      method: "GET",
      network: "eip155:8453",
      source: "cdp_bazaar",
      attempted_at: "2026-12-20T00:00:00.000Z",
      status: "settled",
      purchase_network: "eip155:8453",
      http_status_paid: 200,
      payload_non_empty: true,
      tx_hash: "0x1",
      pay_to: "0xabc",
    },
    {
      endpoint_id: "ep-null",
      resource_url: "https://null-chain.example/api",
      method: "GET",
      network: "eip155:8453",
      source: "cdp_bazaar",
      attempted_at: "2026-12-19T00:00:00.000Z",
      status: "settled",
      purchase_network: null,
      http_status_paid: 200,
      payload_non_empty: true,
      tx_hash: "0x2",
      pay_to: "0xnul",
    },
  ];
  const chains = feedRowChainKeys(flat);
  assert.deepEqual(chains, ["eip155:8453", null]);
  const baseOnly = flat.filter((r) => {
    if (!SIGNED_STATUSES.has(String(r.status))) return false;
    return canonicalFeedPurchaseChain(r.purchase_network == null ? null : String(r.purchase_network)) === "eip155:8453";
  });
  assert.equal(baseOnly.length, 1);
});

test("bazaar annotate picks the latest chain when the listing chain has no row, with or without a hint", () => {
  const base = {
    endpoint_id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    url: "https://bazaar.example/r",
    method: "GET",
    listed_in: "bazaar" as const,
    price_usd: null,
    bazaar_payers_30d: 1,
    settled_not_delivered_30d: 0,
    last_delivered_pay_to_30d: null,
    last_delivered_tx_30d: null,
    record_url: "https://vet402.com/observatory/e/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    host: "bazaar.example",
    policy_allows: [],
    listing_network: "eip155:8453",
    window_purchase_networks: ["eip155:42220", "stellar:pubnet"],
  };
  const rows: DeliveryFeedRow[] = [
    {
      ...base,
      network: "eip155:42220",
      paid_attempts_30d: 1,
      delivered_30d: 1,
      last_attempt_at_30d: "2026-11-19T00:00:00.000Z",
      last_delivered_at_30d: "2026-11-19T00:00:00.000Z",
      last_delivered_network_30d: "eip155:42220",
    },
    {
      ...base,
      network: "stellar:pubnet",
      paid_attempts_30d: 1,
      delivered_30d: 1,
      last_attempt_at_30d: "2026-12-03T00:00:00.000Z",
      last_delivered_at_30d: "2026-12-03T00:00:00.000Z",
      last_delivered_network_30d: "stellar:pubnet",
    },
  ];
  const snap = { as_of: "2026-12-26T00:00:00.000Z", rows };
  const noHint = lookupBazaarDeliveryInSnapshot(snap, "https://bazaar.example/r", "GET");
  assert.equal(noHint!.delivery!.network, "stellar:pubnet");
  assert.equal(noHint!.delivery!.paidAttempts30d, 1);
  const hintedOlder = lookupBazaarDeliveryInSnapshot(snap, "https://bazaar.example/r", "GET", "eip155:42220");
  assert.equal(hintedOlder!.delivery!.network, "eip155:42220");
  assert.equal(hintedOlder!.delivery!.paidAttempts30d, 1);
});

test("lastDeliveredPurchaseOf stays on the chain-filtered purchase set", () => {
  const at = "2026-11-19T10:00:00.000Z";
  const pRows = [
    {
      attempted_at: at,
      status: "settled",
      purchase_network: "eip155:42220",
      pay_to: "0xCelo",
      tx_hash: "0xcelo",
      http_status_paid: 200,
      payload_non_empty: true,
    },
  ];
  const got = lastDeliveredPurchaseOf(pRows, at);
  assert.equal(got.last_delivered_network_30d, "eip155:42220");
  assert.equal(got.last_delivered_pay_to_30d, "0xCelo");
});
