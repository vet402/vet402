// batch-network: 読み取り専用の parse / dedupe（DB なし）。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  listingNetworkRawFromBatchItem,
  parseBatchItem,
} from "@/lib/api/check-batch-handler";

test("listingNetworkRawFromBatchItem: payment_requirements.network が要素の network より先", () => {
  const item = {
    url: "https://api.example.com/x",
    network: "celo",
    payment_requirements: { network: "base", scheme: "exact" },
  };
  assert.equal(listingNetworkRawFromBatchItem(item), "base");
  assert.equal(listingNetworkRawFromBatchItem({ url: "https://api.example.com/x", network: "base" }), "base");
  assert.equal(listingNetworkRawFromBatchItem({ url: "https://api.example.com/x" }), undefined);
});

test("parseBatchItem: 読めない network は invalid_network", () => {
  const base = { url: "https://api.example.com/x" };
  const foo = parseBatchItem({ ...base, network: "foo" }, 0);
  assert.equal(foo.ok, false);
  if (!foo.ok) assert.equal(foo.error, "invalid_network");
  for (const network of [123, null]) {
    const parsed = parseBatchItem({ ...base, network }, 1);
    assert.equal(parsed.ok, false);
    if (!parsed.ok) assert.equal(parsed.error, "invalid_network");
  }
  const empty = parseBatchItem({ ...base, network: "" }, 3);
  assert.equal(empty.ok, true);
  if (empty.ok) assert.equal(empty.listingNetwork, undefined);
});

test("parseBatchItem: 名乗った網は正準 CAIP に入る", () => {
  const celo = parseBatchItem({ url: "https://api.example.com/x", network: "celo" }, 0);
  assert.equal(celo.ok, true);
  if (celo.ok) assert.equal(celo.listingNetwork, "eip155:42220");
  const pr = parseBatchItem(
    {
      url: "https://api.example.com/x",
      payment_requirements: { network: "base", scheme: "exact", amount: "1", asset: "0x1", payTo: "0x2" },
    },
    0,
  );
  assert.equal(pr.ok, true);
  if (pr.ok) assert.equal(pr.listingNetwork, "eip155:8453");
});

test("parseBatchItem: 同じ URL で網が違えば dedupeKey が分かれる", () => {
  const url = "https://api.example.com/pair";
  const base = parseBatchItem({ url, network: "base" }, 0);
  const celo = parseBatchItem({ url, network: "celo" }, 1);
  assert.equal(base.ok, true);
  assert.equal(celo.ok, true);
  if (base.ok && celo.ok) assert.notEqual(base.dedupeKey, celo.dedupeKey);
});

test("parseBatchItem: base と eip155:8453 は同じ dedupeKey", () => {
  const url = "https://api.example.com/pair";
  const short = parseBatchItem({ url, network: "base" }, 0);
  const caip = parseBatchItem({ url, network: "eip155:8453" }, 1);
  assert.equal(short.ok, true);
  assert.equal(caip.ok, true);
  if (short.ok && caip.ok) assert.equal(short.dedupeKey, caip.dedupeKey);
});
