import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  deliveredPredicate,
  inconclusivePredicate,
  inconclusiveSettledPredicate,
} from "@/lib/observatory/delivery";
import {
  l1PublicAggregateMetricsSelectPlain,
  l1PublicAggregateStatusInClause,
  l1PublicAggregateWindowClause,
  reliabilitySql,
} from "@/lib/observatory/l1-public-aggregate";
import {
  RELIABILITY_DEFINITIONS,
  RELIABILITY_REFRESH_SECONDS,
  reliabilityStale,
  type ReliabilityReportOk,
} from "@/lib/reliability/report";

const ROOT = process.cwd();

test("reliabilitySql includes delivery predicates and window", () => {
  const sql = reliabilitySql(30);
  assert.match(sql, new RegExp(deliveredPredicate().replace(/[()]/g, "\\$&").slice(0, 20)));
  assert.ok(sql.includes(deliveredPredicate()));
  assert.ok(sql.includes(inconclusivePredicate()));
  assert.ok(sql.includes(inconclusiveSettledPredicate()));
  assert.ok(sql.includes(l1PublicAggregateWindowClause(30)));
  assert.ok(sql.includes(l1PublicAggregateStatusInClause()));
});

test("state l1 and the reliability report read the same SQL fragment", () => {
  // 受け入れ基準（state と同じ定義）: reader.ts の l1 集計は、reliabilitySql と同じ断片と同じ status 集合を使う。
  const reader = readFileSync(join(ROOT, "src/lib/observatory/reader.ts"), "utf8");
  const start = reader.indexOf("const l1Raw = await db.execute");
  assert.ok(start >= 0);
  const slice = reader.slice(start, reader.indexOf("const l1List", start));
  assert.ok(slice.includes("${sql.raw(l1PublicAggregateMetricsSelectPlain())}"), "reader l1 must use the shared metrics fragment");
  assert.ok(slice.includes("status IN (${sql.raw(l1PublicAggregateStatusInClause())})"), "reader l1 must use the shared status set");
  assert.ok(!/count\(\*\)::int AS attempts/.test(slice), "reader l1 must not restate the counts by hand");
  const noWindow = reliabilitySql(null);
  assert.ok(noWindow.includes(l1PublicAggregateMetricsSelectPlain()));
  assert.ok(noWindow.includes(`status IN (${l1PublicAggregateStatusInClause()})`));
  assert.ok(!noWindow.includes("now() - interval"));
  assert.equal(reliabilitySql(30), noWindow.replace(`status IN (${l1PublicAggregateStatusInClause()})`, `status IN (${l1PublicAggregateStatusInClause()})\n          AND ${l1PublicAggregateWindowClause(30)}`));
});

test("the report module executes reliabilitySql, not a copy", () => {
  const src = readFileSync(join(ROOT, "src/lib/reliability/report.ts"), "utf8");
  assert.ok(src.includes("sql.raw(reliabilitySql(windowDays))"));
  assert.ok(src.includes("sql.raw(reliabilitySql(windowDays, true))"));
  assert.ok(!src.includes("deliveredPredicate("), "the report must not rebuild the predicates");
});

test("reliabilityStale is false inside refresh window", () => {
  const now = Date.parse("2026-11-30T12:00:00Z");
  const report: ReliabilityReportOk = {
    status: "ok",
    windowDays: 30,
    windowStart: "2026-10-31T12:00:00Z",
    windowEnd: "2026-11-30T12:00:00Z",
    computedAt: "2026-11-30T10:00:00Z",
    nextRefreshBy: "2026-11-30T16:00:00Z",
    totals: {
      attempts: 0,
      settled: 0,
      delivered: 0,
      settledNotDelivered: 0,
      settledResultUnseen: 0,
      inconclusive: 0,
      inconclusiveSettled: 0,
    },
    byChain: [],
    refunds: null,
    byTier: null,
    byTierNote: "Seller tiers are not defined yet, so this report has no split by tier.",
    definitions: {
      attempts: "a",
      settled: "b",
      delivered: "c",
      settledNotDelivered: "d",
      settledResultUnseen: "d2",
      inconclusive: "e",
      inconclusiveSettled: "f",
      refundTransfers: "g",
      refundedUnits: "h",
    },
  };
  assert.equal(reliabilityStale(report, now), false);
  assert.equal(
    reliabilityStale(report, now + RELIABILITY_REFRESH_SECONDS * 1000 + 1),
    true,
  );
});

function forbiddenProse(text: string, label: string): void {
  assert.doesNotMatch(text, /\bwe\b|\bour\b|\bus\b/i, `${label}: we/our/us`);
  assert.doesNotMatch(text, /—|–|;/, `${label}: em-dash, en-dash, or semicolon`);
}

function extractPublicStringsFromPage(src: string): string {
  const consts = [...src.matchAll(/const (?:PAGE_TITLE|PAGE_DESCRIPTION) = "([^"]+)"/g)].map((m) => m[1]!);
  const plain = [...src.matchAll(/>([A-Za-z0-9][^<{}&]*?)</g)]
    .map((m) => m[1]!.trim())
    .filter((t) => t.length > 8 && !t.startsWith("className"));
  return [...consts, ...plain].join(" ");
}

test("reliability page and API route prose omit we, dashes, and semicolons", () => {
  const page = readFileSync(join(ROOT, "src/app/reliability/page.tsx"), "utf8");
  const route = readFileSync(join(ROOT, "src/app/api/v1/reliability/route.ts"), "utf8");
  forbiddenProse(extractPublicStringsFromPage(page), "page.tsx");
  const cite = route.match(/cite: `([^`]+)`/)?.[1] ?? "";
  forbiddenProse(cite, "route cite");
  for (const text of Object.values(RELIABILITY_DEFINITIONS)) {
    forbiddenProse(text, "definition");
  }
});

test("reliability API JSON shape has no seller-identifying keys", async () => {
  const sample: ReliabilityReportOk = {
    status: "ok",
    windowDays: 30,
    windowStart: "2026-10-31T00:00:00Z",
    windowEnd: "2026-11-30T00:00:00Z",
    computedAt: "2026-11-30T00:00:00Z",
    nextRefreshBy: "2026-11-30T06:00:00Z",
    totals: {
      attempts: 1,
      settled: 1,
      delivered: 0,
      settledNotDelivered: 1,
      settledResultUnseen: 0,
      inconclusive: 0,
      inconclusiveSettled: 0,
    },
    byChain: [
      {
        chain: "Base",
        label: "Base",
        network: "eip155:8453",
        attempts: 1,
        settled: 1,
        delivered: 0,
        settledNotDelivered: 1,
        settledResultUnseen: 0,
        inconclusive: 0,
        inconclusiveSettled: 0,
      },
    ],
    refunds: { readThrough: null, refundTransfers: 0, refundedUnits: "0", networksRead: ["eip155:8453"] },
    byTier: null,
    byTierNote: "Seller tiers are not defined yet, so this report has no split by tier.",
    definitions: RELIABILITY_DEFINITIONS,
  };
  const json = JSON.stringify(sample);
  assert.doesNotMatch(json, /"host"/);
  assert.doesNotMatch(json, /"payTo"/);
  assert.doesNotMatch(json, /"resource_key"/);
});
test("the freshness monitor goes red on old, missing, or unavailable reports", async () => {
  const { judgeFreshness, FRESHNESS_SLACK_SECONDS, REREAD_WAITS_MS } = await import("../scripts/reliability-freshness");
  // 読み直しは CDN の s-maxage より後でなければ同じ古い値を読むだけになる。
  const route = readFileSync(join(ROOT, "src/app/api/v1/reliability/route.ts"), "utf8");
  const sMaxAge = Number(/s-maxage=(\d+)/.exec(route)?.[1]);
  assert.ok(sMaxAge > 0);
  assert.ok(REREAD_WAITS_MS[0] > sMaxAge * 1000, "the first re-read must wait past the CDN s-maxage");
  const now = Date.parse("2026-11-30T12:00:00Z");
  const limitMs = (RELIABILITY_REFRESH_SECONDS + FRESHNESS_SLACK_SECONDS) * 1000;
  assert.equal(judgeFreshness({ status: "ok", computedAt: new Date(now - limitMs).toISOString() }, now).ok, true);
  assert.equal(judgeFreshness({ status: "ok", computedAt: new Date(now - limitMs - 1000).toISOString() }, now).ok, false);
  assert.equal(judgeFreshness({ status: "unavailable", reason: "query_failed" }, now).ok, false);
  assert.equal(judgeFreshness({ status: "ok" }, now).ok, false);
  assert.equal(judgeFreshness(null, now).ok, false);
});
