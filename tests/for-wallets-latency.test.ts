// /for/wallets の測った速さ（2026-11-29）。頁の数字は public/data/presign-latency.json と同じで、頁に固定で書かない。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  PRESIGN_LATENCY_FACTS,
  presignLatencyFacts,
  utcMinute,
  type PresignLatencyDoc,
} from "@/lib/for-types/presign-latency";

const doc = JSON.parse(readFileSync("public/data/presign-latency.json", "utf8")) as PresignLatencyDoc;
const FORBIDDEN_PUBLIC_ENGLISH = /\b(we|our|us)\b|—|–|;|\bcertified\b|\bguaranteed?\b|\bguarantees\b|\bpromises?\b|\bsafe\b|\balways\b/i;

test("wallets latency: the page rows are the published JSON values", () => {
  const f = PRESIGN_LATENCY_FACTS;
  assert.ok(f, "published JSON has distinct_sellers with p95");
  const d = doc.distinct_sellers!;
  assert.equal(f.measuredAt, utcMinute(d.measured_at));
  assert.equal(f.samples, d.samples);
  assert.equal(f.requests, d.requests);
  assert.equal(f.non200, d.non_200);
  assert.equal(f.skippedNot402, d.skipped_not_402);
  assert.equal(f.skippedNoAnswer, d.skipped_fetch_error);
  const series = [
    { n: d.samples, p: d.server_ms },
    ...(d.decide_samples && d.decide_samples > 0 ? [{ n: d.decide_samples, p: d.decide_ms }] : []),
    { n: d.samples, p: d.wall_ms },
  ];
  assert.equal(f.rows.length, series.length);
  f.rows.forEach((r, i) => {
    assert.equal(r.n, series[i]!.n, `${r.label} n`);
    for (const k of ["p50", "p90", "p95", "p99", "max"] as const) {
      assert.equal(r[k], `${series[i]!.p![k]!.toFixed(1)} ms`, `${r.label} ${k}`);
    }
  });
  assert.equal(f.decideTargetMs, d.target_p95_decide_ms);
  if (d.decide_samples && d.decide_samples > 0) {
    assert.equal(f.decideP95, d.decide_ms!.p95);
    assert.equal(f.decideUnderTarget, d.decide_ms!.p95! < d.target_p95_decide_ms!);
  }
});

test("wallets latency: no number is written into the page source", () => {
  const src = readFileSync("src/components/for-types/PresignLatencySection.tsx", "utf8");
  const lib = readFileSync("src/lib/for-types/presign-latency.ts", "utf8");
  // 測った値も目標も JSON から読む。頁と lib のコード（注釈を除く）に ms の数も目標の 300 も書かない。
  const code = (src + lib).replace(/\/\/.*$/gm, "").replace(/\/\*\*?[\s\S]*?\*\//g, "");
  assert.doesNotMatch(code, /\b\d+(\.\d+)? ?ms\b/);
  assert.doesNotMatch(code, /\b300\b/);
});

test("wallets latency: a JSON without distinct_sellers p95 hides the section", () => {
  assert.equal(presignLatencyFacts({}), null);
  assert.equal(presignLatencyFacts({ distinct_sellers: { samples: 3, server_ms: { p50: 1, p99: 2 } } }), null);
});

test("wallets latency: above the target is said as above, and missing decide_ms gives no target line", () => {
  const base = { measured_at: "2026-11-29T01:02:03.000Z", requests: 2, samples: 2, server_ms: { p50: 1, p90: 2, p95: 3, p99: 4, max: 5 } };
  const above = presignLatencyFacts({ distinct_sellers: { ...base, decide_samples: 2, decide_ms: { p95: 301 }, target_p95_decide_ms: 300 } })!;
  assert.equal(above.decideUnderTarget, false);
  const noTarget = presignLatencyFacts({ distinct_sellers: { ...base, decide_samples: 2, decide_ms: { p95: 100 } } })!;
  assert.equal(noTarget.decideTargetMs, null);
  assert.equal(noTarget.decideUnderTarget, null);
  const none = presignLatencyFacts({ distinct_sellers: base })!;
  assert.equal(none.decideP95, null);
  assert.equal(none.rows.length, 2);
  assert.equal(none.measuredAt, "2026-11-29 01:02 UTC");
});

test("wallets latency: the section English avoids forbidden and promise words", () => {
  const src = readFileSync("src/components/for-types/PresignLatencySection.tsx", "utf8");
  const lib = readFileSync("src/lib/for-types/presign-latency.ts", "utf8");
  const strings = [...(src.match(/>[^<>{}]*[A-Za-z][^<>{}]*</g) ?? []), ...(lib.match(/"[A-Z][^"]*"/g) ?? [])].join("\n");
  assert.ok(strings.includes("Measured speed of the check before sign"));
  assert.doesNotMatch(strings.replace(/[<>]/g, " "), FORBIDDEN_PUBLIC_ENGLISH);
});
