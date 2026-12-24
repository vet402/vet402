// coverage 候補 SELECT: ホスト交互・生行∪日次・15 秒打ち切り（2026-12-19・独立点検の中 3 件）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PgDialect } from "drizzle-orm/pg-core";
import { fillPriorityByDomain } from "@/lib/observatory/reprobe-priority";

const flat = (s: string) => s.replace(/\s+/g, " ");
const read = (p: string) => readFileSync(p, "utf8");

test("coverage ORDER BY: hostSpread が受取より先（受取が違うホストでも交互に届く）", async () => {
  const { l0OrderBy } = await import("@/lib/observatory/coverage");
  const sql = flat(new PgDialect().sqlToQuery(l0OrderBy("coverage")).sql);
  const spread = sql.indexOf("row_number() OVER (PARTITION BY lower(regexp_replace(split_part(e.resource_key");
  const receipt = sql.indexOf("hr.receipt");
  assert.ok(spread >= 0 && receipt > spread, sql);
  assert.ok(sql.indexOf("DESC", receipt) > receipt, sql);
});

test("候補 SQL: ホスト受取は CTE の UNION ALL 集計・相関副問い合わせは ORDER BY に無い", async () => {
  const { l0CoverageHostReceiptCteSql, l0CoverageHostReceiptJoinSql } = await import("@/lib/observatory/coverage");
  const cte = flat(new PgDialect().sqlToQuery(l0CoverageHostReceiptCteSql(true)).sql);
  assert.match(cte, /host_receipt_30d AS/);
  assert.match(cte, /UNION ALL/);
  assert.doesNotMatch(cte, /= censusHostSql\(e\.resource_key\)/);
  const join = flat(new PgDialect().sqlToQuery(l0CoverageHostReceiptJoinSql()).sql);
  assert.match(join, /LEFT JOIN host_receipt_30d hr ON/);
  const runner = read("src/lib/observatory/probe-runner.ts");
  assert.match(runner, /l0CoverageHostReceiptCteSql/);
  assert.match(runner, /l0CoveragePaidPurchaseCteSql/);
  assert.match(runner, /set_config\('statement_timeout'/);
  assert.match(runner, /executeWithLocalStatementTimeout/);
  assert.match(runner, /selectDeadlineAt - now\(\)/);
});

test("受取 DESC 優先の並びだと 2 位ホストの未測定は登録ドメイン上限の外に残る（再現）", async () => {
  type Row = { id: string; h: string };
  const rows: Row[] = [];
  for (let i = 0; i < 800; i++) rows.push({ id: `h1-${i}`, h: "big.example" });
  rows.push({ id: "h2-never", h: "small.example" });
  const selected = await fillPriorityByDomain(async (offset, size) => rows.slice(offset, offset + size), {
    perDomain: 113,
    limit: 115,
    pageSize: 200,
    maxPages: 4,
    domainOf: (r) => r.h,
  });
  assert.ok(!selected.some((r) => r.id === "h2-never"), "旧並びの欠陥を固定");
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

test("受取キー: 生行だけのホストと日次だけのホストが同額なら並びは hostSpread で交互", async () => {
  const { l0CoverageHostReceiptCteSql } = await import("@/lib/observatory/coverage");
  const cte = new PgDialect().sqlToQuery(l0CoverageHostReceiptCteSql(true)).sql;
  assert.match(cte, /FROM settlements s/);
  assert.match(cte, /FROM settlement_daily sd/);
  assert.match(cte, /GROUP BY host/);
});

test("受取 CTE: 同一 endpoint・日が生行と日次の両方にあるとき生行は数えない（二重計上の再現）", async () => {
  const { l0CoverageHostReceiptCteSql } = await import("@/lib/observatory/coverage");
  const cte = flat(new PgDialect().sqlToQuery(l0CoverageHostReceiptCteSql(true)).sql);
  assert.match(cte, /NOT EXISTS \(\s*SELECT 1 FROM settlement_daily sd_ov/);
  assert.match(cte, /sd_ov\.endpoint_id = s\.endpoint_id/);
  assert.match(cte, /sd_ov\.day = /);
});

test("coverage hostSpread は受取 JOIN と同じ censusHost(resource_key) 単位", async () => {
  const { l0OrderBy } = await import("@/lib/observatory/coverage");
  const sql = flat(new PgDialect().sqlToQuery(l0OrderBy("coverage")).sql);
  assert.match(sql, /PARTITION BY lower\(regexp_replace\(split_part\(e\.resource_key, '\/', 1\), ':\[0-9\]\+\$', ''\)\)/);
  assert.doesNotMatch(sql, /PARTITION BY lower\(split_part\(split_part\(e\.resource_url/);
});