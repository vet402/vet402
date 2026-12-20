import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildBucketAggregate,
  PRICE_REFERENCE_MIN_USD_READABLE_LISTINGS,
} from "@/lib/price-reference/aggregate";

const usdPurchase = (amountMicro: bigint, delivered = true) => ({
  endpointId: "a",
  status: "settled" as const,
  httpStatusPaid: delivered ? 200 : 500,
  payloadNonEmpty: true,
  amountMicro,
  eurcMicro: null,
});

test("USD-readable listing floor is the exported implementation constant", () => {
  assert.equal(PRICE_REFERENCE_MIN_USD_READABLE_LISTINGS, 1);
  const src = readFileSync("src/lib/price-reference/aggregate.ts", "utf8");
  assert.match(src, /priceMicros\.length >= PRICE_REFERENCE_MIN_USD_READABLE_LISTINGS/);
});

test("k-anonymity masks price fields when listings or distinct settled are low", () => {
  const out = buildBucketAggregate({
    input: { use_bucket: "weather", network: null },
    listings_n: 2,
    distinct_settled_30d: 15,
    distinct_settled_usd_30d: 15,
    purchases: [usdPurchase(1_000_000n)],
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
  const purchases = [
    ...micros.map((amountMicro, i) => ({
      endpointId: `e${i}`,
      status: "settled" as const,
      httpStatusPaid: i < 3 ? 200 : 500,
      payloadNonEmpty: true,
      amountMicro,
      eurcMicro: null,
    })),
    ...Array.from({ length: 3 }, () => ({
      endpointId: "e0",
      status: "settled" as const,
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      amountMicro: 1_000_000n,
      eurcMicro: null,
    })),
    ...Array.from({ length: 3 }, () => ({
      endpointId: "e1",
      status: "settled" as const,
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      amountMicro: 2_000_000n,
      eurcMicro: null,
    })),
    ...Array.from({ length: 2 }, () => ({
      endpointId: "e2",
      status: "settled" as const,
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      amountMicro: 3_000_000n,
      eurcMicro: null,
    })),
    ...Array.from({ length: 2 }, () => ({
      endpointId: "e3",
      status: "settled" as const,
      httpStatusPaid: 500,
      payloadNonEmpty: true,
      amountMicro: 4_000_000n,
      eurcMicro: null,
    })),
  ];
  const out = buildBucketAggregate({
    input: { use_bucket: "weather", network: null },
    listings_n: 4,
    distinct_settled_30d: 10,
    distinct_settled_usd_30d: 10,
    purchases,
    protectPass: 2,
    protectFail: 1,
    protectRatePublishable: true,
  });
  assert.equal(out.status, "ok");
  assert.equal(out.delivered_rate_30d, 0.785714);
  assert.ok(out.price_usd);
  assert.equal(out.price_usd!.median, "2.500000");
  assert.equal(out.effective_price_median_usd, "3.181819");
  assert.equal(out.protect_pass_rate_30d, null);
});

test("effective_price_median_usd rounds median 2.5 over delivered rate to 6 decimal places", () => {
  const micros = [1_000_000n, 2_000_000n, 3_000_000n, 4_000_000n];
  const purchases = [
    ...micros.map((amountMicro, i) => ({
      endpointId: `e${i}`,
      status: "settled" as const,
      httpStatusPaid: i < 3 ? 200 : 500,
      payloadNonEmpty: true,
      amountMicro,
      eurcMicro: null,
    })),
    ...Array.from({ length: 3 }, () => ({
      endpointId: "e0",
      status: "settled" as const,
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      amountMicro: 1_000_000n,
      eurcMicro: null,
    })),
    ...Array.from({ length: 3 }, () => ({
      endpointId: "e1",
      status: "settled" as const,
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      amountMicro: 2_000_000n,
      eurcMicro: null,
    })),
    ...Array.from({ length: 2 }, () => ({
      endpointId: "e2",
      status: "settled" as const,
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      amountMicro: 3_000_000n,
      eurcMicro: null,
    })),
    ...Array.from({ length: 2 }, () => ({
      endpointId: "e3",
      status: "settled" as const,
      httpStatusPaid: 500,
      payloadNonEmpty: true,
      amountMicro: 4_000_000n,
      eurcMicro: null,
    })),
  ];
  const out = buildBucketAggregate({
    input: { use_bucket: "weather", network: null },
    listings_n: 4,
    distinct_settled_30d: 10,
    distinct_settled_usd_30d: 10,
    purchases,
    protectPass: 0,
    protectFail: 0,
  });
  assert.equal(out.status, "ok");
  assert.equal(out.price_usd!.median, "2.500000");
  assert.equal(out.delivered_rate_30d, 0.785714);
  assert.equal(out.effective_price_median_usd, "3.181819");
});

test("medium1: protect_pass_rate stays null when protectRatePublishable is false", () => {
  const micros = [1_000_000n, 2_000_000n, 3_000_000n, 4_000_000n];
  const purchases = micros.map((amountMicro, i) => ({
    endpointId: `e${i}`,
    status: "settled" as const,
    httpStatusPaid: 200,
    payloadNonEmpty: true,
    amountMicro,
    eurcMicro: null,
  }));
  const out = buildBucketAggregate({
    input: { use_bucket: "weather", network: null },
    listings_n: 4,
    distinct_settled_30d: 10,
    distinct_settled_usd_30d: 10,
    purchases,
    protectPass: 0,
    protectFail: 3,
    protectRatePublishable: false,
  });
  assert.equal(out.status, "ok");
  assert.equal(out.protect_pass_rate_30d, null);
});

test("insufficient_sample masks protect_pass_rate even when pass and fail counts exist", () => {
  const out = buildBucketAggregate({
    input: { use_bucket: "weather", network: null },
    listings_n: 2,
    distinct_settled_30d: 15,
    distinct_settled_usd_30d: 0,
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
    distinct_settled_usd_30d: 0,
    purchases: [
      {
        endpointId: "a",
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        amountMicro: null,
        eurcMicro: null,
      },
    ],
    protectPass: 0,
    protectFail: 0,
  });
  assert.equal(out.status, "insufficient_sample");
  assert.equal(out.price_usd, null);
});

test("payloadNonEmpty null is not counted as delivered", () => {
  const purchases = Array.from({ length: 10 }, (_, i) => ({
    endpointId: `e${i}`,
    status: "settled" as const,
    httpStatusPaid: 200,
    payloadNonEmpty: null,
    amountMicro: 1_000_000n,
    eurcMicro: null,
  }));
  const out = buildBucketAggregate({
    input: { use_bucket: "weather", network: null },
    listings_n: 10,
    distinct_settled_30d: 10,
    distinct_settled_usd_30d: 10,
    purchases,
    protectPass: 0,
    protectFail: 0,
  });
  assert.equal(out.status, "ok");
  assert.equal(out.price_usd!.median, "1.000000");
  assert.equal(out.delivered_rate_30d, null);
  assert.equal(out.effective_price_median_usd, null);
});

test("delivered_rate uses only delivery-judgeable USD rows in numerator and denominator", () => {
  const purchases = [
    ...Array.from({ length: 10 }, (_, i) => ({
      endpointId: `judge-${i}`,
      status: "settled" as const,
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      amountMicro: 1_000_000n,
      eurcMicro: null,
    })),
    ...Array.from({ length: 5 }, (_, i) => ({
      endpointId: `unknown-${i}`,
      status: "settled" as const,
      httpStatusPaid: 200,
      payloadNonEmpty: null,
      amountMicro: 1_000_000n,
      eurcMicro: null,
    })),
  ];
  const out = buildBucketAggregate({
    input: { use_bucket: "weather", network: null },
    listings_n: 10,
    distinct_settled_30d: 10,
    distinct_settled_usd_30d: 10,
    purchases,
    protectPass: 0,
    protectFail: 0,
  });
  assert.equal(out.status, "ok");
  assert.equal(out.delivered_rate_30d, 1);
  assert.equal(out.effective_price_median_usd, "1.000000");
});

test("EURC settled does not lower USD delivered_rate or effective price", () => {
  const out = buildBucketAggregate({
    input: { use_bucket: "weather", network: null },
    listings_n: 4,
    distinct_settled_30d: 10,
    distinct_settled_usd_30d: 10,
    purchases: [
      usdPurchase(1_000_000n, true),
      ...Array.from({ length: 9 }, (_, i) => ({
        endpointId: `usd-${i}`,
        status: "settled" as const,
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        amountMicro: 1_000_000n,
        eurcMicro: null,
      })),
      {
        endpointId: "eurc",
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        amountMicro: null,
        eurcMicro: 2_000_000n,
      },
    ],
    protectPass: 0,
    protectFail: 0,
  });
  assert.equal(out.status, "ok");
  assert.equal(out.delivered_rate_30d, 1);
  assert.equal(out.price_usd!.median, "1.000000");
  assert.equal(out.effective_price_median_usd, "1.000000");
});

test("EURC-only settled stays insufficient_sample without price_usd", () => {
  const out = buildBucketAggregate({
    input: { use_bucket: "weather", network: null },
    listings_n: 4,
    distinct_settled_30d: 10,
    distinct_settled_usd_30d: 0,
    purchases: [
      {
        endpointId: "e1",
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        amountMicro: null,
        eurcMicro: 1_500_000n,
      },
    ],
    protectPass: 0,
    protectFail: 0,
  });
  assert.equal(out.status, "insufficient_sample");
  assert.equal(out.price_usd, null);
  assert.equal(out.delivered_rate_30d, null);
});

test("counterexample C: ten distinct settled but one USD endpoint does not unlock price_usd", () => {
  const purchases = [
    {
      endpointId: "usd-only",
      status: "settled" as const,
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      amountMicro: 1_000_000n,
      eurcMicro: null,
    },
    ...Array.from({ length: 9 }, (_, i) => ({
      endpointId: `eurc-${i}`,
      status: "settled" as const,
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      amountMicro: null,
      eurcMicro: 1_000_000n,
    })),
  ];
  const out = buildBucketAggregate({
    input: { use_bucket: "weather", network: null },
    listings_n: 4,
    distinct_settled_30d: 10,
    distinct_settled_usd_30d: 1,
    purchases,
    protectPass: 0,
    protectFail: 0,
  });
  assert.equal(out.status, "insufficient_sample");
  assert.equal(out.price_usd, null);
  assert.equal(out.delivered_rate_30d, null);
  assert.equal(out.effective_price_median_usd, null);
});