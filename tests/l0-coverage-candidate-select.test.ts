// coverage 候補 SELECT: settlements 走査なし・1 回の回で 1 SELECT・hostSpread（2026-12-25）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PgDialect } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { fillPriorityByDomain } from "@/lib/observatory/reprobe-priority";
import {
  l0CoverageCandidateOrderBySql,
  l0CoverageFallbackOrderBySql,
  l0CoverageProbeWhereSql,
  l0OrderBy,
} from "@/lib/observatory/coverage";
import { l0CoveragePaidPurchaseCteSql, l0CoveragePaidPurchaseJoinSql } from "@/lib/observatory/l0-coverage7d";

const flat = (s: string) => s.replace(/\s+/g, " ");
const read = (p: string) => readFileSync(p, "utf8");

function renderCoverageCandidateSql(orderBy = l0CoverageCandidateOrderBySql()): string {
  const q = sql`
    WITH ${l0CoveragePaidPurchaseCteSql()}
    SELECT e.id FROM x402_endpoints e
    ${l0CoveragePaidPurchaseJoinSql()}
    LEFT JOIN LATERAL (SELECT max(p.probed_at) AS last_probed_at FROM x402_l0_probes p WHERE p.endpoint_id = e.id) lp ON true
    WHERE ${l0CoverageProbeWhereSql()}
    ORDER BY ${orderBy}
    LIMIT 1`;
  return flat(new PgDialect().sqlToQuery(q).sql);
}

test("coverage 候補 SQL に settlements・settlement_daily の走査が無い", () => {
  const primary = renderCoverageCandidateSql();
  const fallback = renderCoverageCandidateSql(l0CoverageFallbackOrderBySql());
  for (const body of [primary, fallback]) {
    assert.doesNotMatch(body, /\bFROM settlements\b/);
    assert.doesNotMatch(body, /\bFROM settlement_daily\b/);
    assert.match(body, /paid_purchase_endpoints/);
  }
});

test("coverage ORDER BY: 4 段のあと hostSpread → 古い順（受取キーなし）", () => {
  const sqlText = flat(new PgDialect().sqlToQuery(l0CoverageCandidateOrderBySql()).sql);
  const spread = sqlText.indexOf("row_number() OVER (PARTITION BY lower(regexp_replace(split_part(e.resource_key");
  assert.ok(spread >= 0, sqlText);
  assert.doesNotMatch(sqlText, /hr\.receipt/);
  assert.doesNotMatch(sqlText, /settlements/);
});

test("c1・c2・all の ORDER BY は従来のまま（coverage 段・受取を含まない）", () => {
  const render = (tier: "c1" | "c2" | "all") => flat(new PgDialect().sqlToQuery(l0OrderBy(tier)).sql);
  const c1 = render("c1");
  const c2 = render("c2");
  const all = render("all");
  assert.match(c1, /rule_change_reprobe/);
  assert.doesNotMatch(c2, /host_receipt_30d/);
  assert.doesNotMatch(all, /COALESCE\(lp\.last_probed_at > now\(\) - interval '7 days'/);
  assert.equal(c2, all);
});

test("hostSpread 優先の並びなら 2 位ホストの未測定が上限の内側に入る", async () => {
  type Row = { id: string; h: string };
  const rows: Row[] = [];
  for (let i = 0; i < 400; i++) {
    rows.push({ id: `h1-${i}`, h: "big.example" });
    if (i === 0) rows.push({ id: "h2-never", h: "small.example" });
  }
  const selected = await fillPriorityByDomain(async (offset, size) => rows.slice(offset, offset + size), {
    perDomain: 113,
    limit: 115,
    pageSize: 200,
    maxPages: 4,
    domainOf: (r) => r.h,
  });
  assert.ok(selected.some((r) => r.id === "h2-never"));
});

test("ランナー: coverage は 1 回の候補 SELECT（メモリで頁切り）・45 秒上限・逃げ道", () => {
  const runner = read("src/lib/observatory/probe-runner.ts");
  assert.doesNotMatch(runner, /l0CoverageHostReceipt/);
  assert.match(runner, /L0_PROBE_COVERAGE_CANDIDATE_SELECT_CAP_MS/);
  assert.match(runner, /L0_PROBE_COVERAGE_FALLBACK_SELECT_CAP_MS/);
  assert.match(runner, /l0CoverageFallbackOrderBySql/);
  assert.match(runner, /pool\.slice\(offset, offset \+ size\)/);
  assert.match(runner, /fetchLimit,\s*\n\s*0,/);
});

test("l0-coverage ルート: SELECT 切れで probed 0 なら 500・fallback は selection ログ", () => {
  const route = read("src/app/api/cron/l0-coverage/route.ts");
  assert.match(route, /no_candidates_selected/);
  assert.match(route, /status: 500/);
  assert.match(route, /selection: summary\.selection/);
});