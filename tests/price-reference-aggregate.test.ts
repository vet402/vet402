import { test } from "node:test";
import assert from "node:assert/strict";
import { buildBucketAggregate } from "@/lib/price-reference/aggregate";

test("k-anonymity masks price fields when listings or distinct settled are low", () => {
  const out = buildBucketAggregate({
    input: { use_bucket: "weather", network: null },
    listings_n: 2,
    distinct_settled_30d: 15,
    purchases: [
      {
        endpointId: "a",
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        amountMicro: 1_000_000n,
      },
    ],
    protectPass: 0,
    protectFail: 0,
  });
  assert.equal(out.status, "insufficient_sample");
  assert.equal(out.price_usd, null);
  assert.equal(out.delivered_rate_30d, null);
  assert.equal(out.listings_n, 2);
});

test("effective price uses median over delivered rate when sample is sufficient", () => {
  const micros = [1_000_000n, 2_000_000n, 3_000_000n, 4_000_000n];
  const purchases = micros.map((amountMicro, i) => ({
    endpointId: `e${i}`,
    status: "settled" as const,
    httpStatusPaid: i < 3 ? 200 : 500,
    payloadNonEmpty: true,
    amountMicro,
  }));
  const out = buildBucketAggregate({
    input: { use_bucket: "weather", network: null },
    listings_n: 4,
    distinct_settled_30d: 10,
    purchases,
    protectPass: 2,
    protectFail: 1,
  });
  assert.equal(out.status, "ok");
  assert.equal(out.delivered_rate_30d, 0.75);
  assert.ok(out.price_usd);
  assert.equal(out.price_usd!.median, "2.500000");
  assert.equal(out.effective_price_median_usd, "3.333334");
  assert.equal(out.protect_pass_rate_30d, 0.666667);
});

test("insufficient_sample masks protect_pass_rate even when pass and fail counts exist", () => {
  const out = buildBucketAggregate({
    input: { use_bucket: "weather", network: null },
    listings_n: 2,
    distinct_settled_30d: 15,
    purchases: [],
    protectPass: 2,
    protectFail: 0,
  });
  assert.equal(out.status, "insufficient_sample");
  assert.equal(out.protect_pass_rate_30d, null);
});

test("ok without convertible purchase amounts stays insufficient_sample", () => {
  const out = buildBucketAggregate({
    input: { use_bucket: "weather", network: null },
    listings_n: 4,
    distinct_settled_30d: 10,
    purchases: [
      {
        endpointId: "a",
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        amountMicro: null,
      },
    ],
    protectPass: 0,
    protectFail: 0,
  });
  assert.equal(out.status, "insufficient_sample");
  assert.equal(out.price_usd, null);
});