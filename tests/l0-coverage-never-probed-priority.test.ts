// l0-coverage: 未測定が窓の外の古い測定より先に候補へ入ること（2026-12-19）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { PgDialect } from "drizzle-orm/pg-core";
import { l0Coverage7dQueueClassSql } from "@/lib/observatory/l0-coverage7d";
import { fillPriorityByDomain } from "@/lib/observatory/reprobe-priority";

test("列の先頭: 未測定は窓の外の古い測定より前の段", () => {
  const qs = new PgDialect().sqlToQuery(l0Coverage7dQueueClassSql()).sql.replace(/\s+/g, " ");
  const never = qs.indexOf("WHEN lp.last_probed_at IS NULL THEN 1");
  const older = qs.indexOf("WHEN NOT COALESCE(lp.last_probed_at > now() - interval '7 days', false) THEN 2");
  assert.ok(never >= 0 && older > never, qs);
});

test("coverage の ORDER BY: 30 日受取の多いホストを hostSpread の前へ", async () => {
  const { l0OrderBy } = await import("@/lib/observatory/coverage");
  const sql = new PgDialect().sqlToQuery(l0OrderBy("coverage")).sql.replace(/\s+/g, " ");
  const receipt = sql.indexOf("DESC");
  const spread = sql.indexOf("row_number() OVER (PARTITION BY lower(split_part");
  assert.ok(receipt >= 0 && spread > receipt, sql);
  assert.match(sql, /settlement_daily/);
});

test("SQL の並びどおりに並べた未測定は fillPriorityByDomain で登録ドメイン上限の内側に入る", async () => {
  type Row = { id: string; d: string };
  // 段 2（窓の外の古い測定）が同じ登録ドメインで先頭を埋めていた形を再現する。
  const rows: Row[] = [
    ...Array.from({ length: 120 }, (_, i) => ({ id: `old-${i}`, d: "massive.com" })),
    { id: "never-0", d: "massive.com" },
    { id: "never-1", d: "massive.com" },
    { id: "thin-0", d: "thin.example" },
  ];
  const withoutPriority = await fillPriorityByDomain(async (offset, size) => rows.slice(offset, offset + size), {
    perDomain: 113,
    limit: 115,
    pageSize: 200,
    maxPages: 4,
    domainOf: (r) => r.d,
  });
  assert.ok(!withoutPriority.some((r) => r.id.startsWith("never")), "未測定が後ろにあると上限で落ちる");

  const withPriority: Row[] = [
    { id: "never-0", d: "massive.com" },
    { id: "never-1", d: "massive.com" },
    ...Array.from({ length: 120 }, (_, i) => ({ id: `old-${i}`, d: "massive.com" })),
    { id: "thin-0", d: "thin.example" },
  ];
  const selected = await fillPriorityByDomain(async (offset, size) => withPriority.slice(offset, offset + size), {
    perDomain: 113,
    limit: 115,
    pageSize: 200,
    maxPages: 4,
    domainOf: (r) => r.d,
  });
  assert.deepEqual(
    selected.filter((r) => r.id.startsWith("never")).map((r) => r.id),
    ["never-0", "never-1"],
    "未測定が先頭段なら同じ上限でも選ばれる",
  );
  assert.ok(selected.some((r) => r.id === "thin-0"), "ドメイン上限で空いた枠は他ドメインへ");
});