import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MEASUREMENT_AGE_DEFINITION,
  ageHoursSince,
  l0FreshnessBucket,
  percentileNearestRank,
  roundAge1,
  summarizeL0MeasurementAges,
} from "@/lib/observatory/measurement-age";
import { SELLER_RETEST_REQUEST_SOURCE } from "@/lib/observatory/seller-retest-requests";
import { EVM_LANE_ENDPOINT_SOURCE } from "@/lib/observatory/evm-lane-ingest";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

test("measurementAgeDefinition matches coverage7d population wording", () => {
  assert.match(MEASUREMENT_AGE_DEFINITION, new RegExp(SELLER_RETEST_REQUEST_SOURCE));
  assert.match(MEASUREMENT_AGE_DEFINITION, new RegExp(EVM_LANE_ENDPOINT_SOURCE));
  assert.doesNotMatch(MEASUREMENT_AGE_DEFINITION, /[—–;]|\bwe\b/i);
  assert.ok(MEASUREMENT_AGE_DEFINITION.includes("coverage7d"));
});

test("l0FreshnessBucket: never and exactly 24h boundary", () => {
  const now = new Date("2026-11-30T12:00:00.000Z");
  assert.equal(l0FreshnessBucket(null, now), "never");
  const at24h = new Date(now.getTime() - 24 * 3_600_000);
  assert.equal(l0FreshnessBucket(at24h, now), "within7d", "exactly 24h is not within24h");
  const justInside24h = new Date(now.getTime() - 24 * 3_600_000 + 1);
  assert.equal(l0FreshnessBucket(justInside24h, now), "within24h");
  const at7d = new Date(now.getTime() - 7 * 86_400_000);
  assert.equal(l0FreshnessBucket(at7d, now), "within30d");
  const older = new Date(now.getTime() - 31 * 86_400_000);
  assert.equal(l0FreshnessBucket(older, now), "older");
});

test("summarizeL0MeasurementAges counts buckets and percentiles", () => {
  const now = new Date("2026-11-30T00:00:00.000Z");
  const ages = [
    null,
    new Date(now.getTime() - 2 * 3_600_000),
    new Date(now.getTime() - 3 * 86_400_000),
    new Date(now.getTime() - 20 * 86_400_000),
    new Date(now.getTime() - 60 * 86_400_000),
  ];
  const { buckets, p50Hours, p90Hours } = summarizeL0MeasurementAges(ages, now);
  assert.deepEqual(buckets, { within24h: 1, within7d: 1, within30d: 1, older: 1, never: 1 });
  const hours = ages.filter((a): a is Date => a !== null).map((a) => ageHoursSince(a, now)).sort((a, b) => a - b);
  assert.equal(p50Hours, roundAge1(percentileNearestRank(hours, 50)));
  assert.equal(p90Hours, roundAge1(percentileNearestRank(hours, 90)));
});

test("state route exports measurementAge keys", () => {
  const route = read("src/app/api/v1/observatory/state/route.ts");
  assert.match(route, /measurementAge/);
  assert.match(route, /measurementAgeDefinition/);
  assert.match(route, /MEASUREMENT_AGE_DEFINITION/);
});