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

test("purchaseProtocolKey classifies Tempo, x402 versions, and unknown", () => {
  assert.equal(purchaseProtocolKey({ network: "eip155:4217", challenge402: null }), "mpp");
  assert.equal(
    purchaseProtocolKey({ network: "eip155:8453", challenge402: { protocol: "x402", x402Version: 2 } }),
    "x402_v2",
  );
  assert.equal(
    purchaseProtocolKey({ network: "eip155:8453", challenge402: { protocol: "x402", x402Version: 1 } }),
    "x402_v1",
  );
  assert.equal(purchaseProtocolKey({ network: "eip155:8453", challenge402: null }), "unknown");
});

test("listingProtocolKey maps L0 dialects", () => {
  assert.equal(listingProtocolKey("v1"), "x402_v1");
  assert.equal(listingProtocolKey("v2"), "x402_v2");
  assert.equal(listingProtocolKey("mpp"), "mpp");
  assert.equal(listingProtocolKey("both"), "unknown");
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