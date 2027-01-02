// The stored records and the payment keys of the weather kind, as they were before there was a second kind.
import "./_fresh-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { forecastSha256, parseForecast, proofOf } from "../dist/scored-buyer/forecast.js";
import { forecastPayer } from "../dist/scored-buyer/pay-forecast.js";

const H = 3_600_000;
const SHOP_A = "https://a.example/f";
const SHOP_B = "https://b.example/f";

const FIXED_FORECAST = {
  v: 1,
  role: "wx-buyer",
  question: { kind: "temp_max", station: "KSEA", start_ms: 1_704_067_200_000, end_ms: 1_704_067_200_000 + 24 * H },
  picks: [
    { shop: SHOP_A, value_dc: 125, period_start_ms: 1_704_067_200_000, period_end_ms: 1_704_067_200_000 + 24 * H, receipt_sha256: "a".repeat(64) },
    { shop: SHOP_B, value_dc: 130, period_start_ms: 1_704_067_200_000, period_end_ms: 1_704_067_200_000 + 24 * H, receipt_sha256: "b".repeat(64) },
  ],
  rule: "abs-error-1",
  answer_source: "nws-observations-1",
  made_at_ms: 1_704_067_200_000 - H,
};

test("weather golden: forecast sha256 unchanged", () => {
  const p = parseForecast(FIXED_FORECAST);
  assert.equal(p.ok, true);
  assert.equal(forecastSha256(p.forecast), "146aa8afc36a5756da9ecdd465576dcb7cb26fd814f5f1df54dfc38fc54a1d36");
});

test("weather golden: proof anchor before_start unchanged", () => {
  const f = parseForecast(FIXED_FORECAST).forecast;
  assert.deepEqual(proofOf(f, { sha256: forecastSha256(f), anchored_at_ms: f.question.start_ms - 1 }), {
    ok: true,
    kind: "before_start",
  });
});

test("weather golden: the key and the URL of a payment unchanged", async () => {
  const calls = [];
  const shop = "https://a.example/forecast";
  const payer = forecastPayer({
    safePay: async (url, _init, options) => (calls.push([url, options.idempotencyKey]), { status: "already_paid", attempts: [] }),
    options: {}, journal: { get: async () => null }, readPayment: async () => null, role: "weather", shapes: { [shop]: "data_daily" },
  });
  await payer.pay({ shop, station: "KSEA", local_date: "2027-02-03", max_units: 3000 });
  assert.deepEqual(calls, [["https://a.example/forecast?lat=47.44472&lon=-122.31361&days=3&hours=0&units=metric", "3e599d32263f5f8b8f8482ad35847968d398cee775d4ed14a489c1a3cfd9d779"]]);
});
