import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import {
  DELIVERY_BY_PROTOCOL_DEFINITION,
  DELIVERY_BY_PROTOCOL_MIN_SAMPLE,
  deliveryRateOrNull,
  listingProtocolKey,
  purchaseProtocolKey,
} from "@/lib/observatory/delivery-by-protocol";

const read = (p: string) => readFileSync(p, "utf8");

test("purchaseProtocolKey classifies by Tempo network first, then the L0 dialect", () => {
  assert.equal(purchaseProtocolKey({ network: "eip155:4217", dialect: null }), "mpp");
  assert.equal(purchaseProtocolKey({ network: "eip155:42431", dialect: "v2" }), "mpp");
  assert.equal(purchaseProtocolKey({ network: "solana:mainnet", dialect: "mpp" }), "mpp");
  assert.equal(purchaseProtocolKey({ network: "eip155:8453", dialect: "v2" }), "x402_v2");
  assert.equal(purchaseProtocolKey({ network: "eip155:8453", dialect: "both" }), "x402_v2");
  assert.equal(purchaseProtocolKey({ network: "eip155:8453", dialect: "v1" }), "x402_v1");
  assert.equal(purchaseProtocolKey({ network: "eip155:8453", dialect: "unpayable" }), "unknown");
  assert.equal(purchaseProtocolKey({ network: null, dialect: null }), "unknown");
});

test("listingProtocolKey maps L0 dialects", () => {
  assert.equal(listingProtocolKey("v1"), "x402_v1");
  assert.equal(listingProtocolKey("v2"), "x402_v2");
  assert.equal(listingProtocolKey("both"), "x402_v2");
  assert.equal(listingProtocolKey("mpp"), "mpp");
  assert.equal(listingProtocolKey("unpayable"), "unknown");
  assert.equal(listingProtocolKey(null), "unknown");
});

test("the protocol split never names the purchase evidence columns", () => {
  const lib = read("src/lib/observatory/delivery-by-protocol.ts");
  assert.doesNotMatch(lib, /challenge_402|payment_payload|challenge402|paymentPayload/);
});

test("deliveryRateOrNull uses min sample 20", () => {
  assert.equal(deliveryRateOrNull(1, 19), null);
  assert.equal(deliveryRateOrNull(10, 20), 0.5);
});

test("route is key-less and returns license fields", async () => {
  const prev = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    const { GET } = await import("@/app/api/v1/observatory/delivery-by-protocol/route");
    const res = await GET(new NextRequest("http://localhost/api/v1/observatory/delivery-by-protocol"));
    assert.equal(res.status, 503);
  } finally {
    if (prev === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prev;
  }
  const route = read("src/app/api/v1/observatory/delivery-by-protocol/route.ts");
  assert.equal(/authorization|api[_-]?key|bearer/i.test(route), false);
  assert.ok(DELIVERY_BY_PROTOCOL_DEFINITION.includes("vet402"));
  assert.equal(DELIVERY_BY_PROTOCOL_MIN_SAMPLE, 20);
});

test("openapi and llms mention delivery-by-protocol", () => {
  const openapi = read("docs/openapi.yaml");
  const start = openapi.indexOf("  /api/v1/observatory/delivery-by-protocol:");
  assert.ok(start >= 0, "openapi path");
  const slice = openapi.slice(start, start + 2500);
  assert.match(slice, /security: \[\]/);
  assert.doesNotMatch(slice, /\bwe\b/i);
  const llms = read("public/llms.txt");
  assert.ok(llms.includes("delivery-by-protocol"));
});