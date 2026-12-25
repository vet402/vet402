// ============================================================
// 見届けていない払いと、202 の結果を後で取りに行った結果の公開（2026-12-08・async-result-public.ts）。
//
// 守ること:
//  1. state（l1.settledResultUnseenByAnswer・l1.asyncResultFollow）と export.csv?include=async_result が同じ式から数える。
//  2. delivered のバケツは l1.delivered に入る式（asyncResultDeliveredPredicate と同じ asyncMetaDeliveredSql）。
//  3. 和: accepted202 + noAnswer = settledResultUnseen、バケツの和 = settledAccepted202、settledAccepted202 − delivered = accepted202。
//  4. 発効（2026-12-08.2）より前の fetchedAt は not_followed（判定と同じく数えない）。
//  5. 既定の export の 21 列・月次凍結の列は変えない。include は 1 つだけ。
//  6. 既存の公開の数（attempts・settled・delivered・inconclusive・settledNotDelivered・settledResultUnseen）は動かない。
//
// DB の試験: TEST_DATABASE_URL=postgres://localhost/<試験用> npx tsx --test --test-force-exit tests/async-result-public.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";

import {
  ASYNC_RESULT_PUBLIC_BUCKETS,
  EXPORT_CSV_COLUMNS_ASYNC_RESULT,
  asyncResultBucketSql,
  asyncResultPublicFromRow,
  asyncResultPublicSelectPlain,
  resultUnseenColumnSql,
  settledResultUnseenAcceptedPredicate,
} from "@/lib/observatory/async-result-public";
import { asyncMetaDeliveredSql, asyncResultDeliveredPredicate, settledResultUnseenPredicate } from "@/lib/observatory/delivery";
import { EXPORT_CSV_COLUMNS } from "@/lib/observatory/export-columns";
import { EXPORT_CSV_INCLUDE_ALLOWED, ledgerExportCsvShape } from "@/lib/observatory/export-csv-ledger-shape";
import { l1PublicAggregateMetricsSelectPlain } from "@/lib/observatory/l1-public-aggregate";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

test("SQL: delivered のバケツは l1.delivered と同じ式・見届けていない 202 は settledResultUnseen と同じ式から作る", () => {
  const b = asyncResultBucketSql("pu");
  assert.ok(b.includes(`WHEN ${asyncMetaDeliveredSql("pu")} THEN 'delivered'`));
  assert.ok(settledResultUnseenAcceptedPredicate("pu").includes(`NOT ${asyncResultDeliveredPredicate("pu")}`));
  assert.ok(resultUnseenColumnSql("pu").includes(settledResultUnseenPredicate("pu")));
  for (const k of ASYNC_RESULT_PUBLIC_BUCKETS) assert.ok(asyncResultPublicSelectPlain().includes(`AS async_result_${k}`));
  assert.throws(() => asyncResultBucketSql("pu; drop"), /alias/);
});

test("既存の公開の集計の断片（/reliability と共有）は変えていない", () => {
  const m = l1PublicAggregateMetricsSelectPlain();
  assert.ok(!m.includes("async_result_"), "l1PublicAggregateMetricsSelectPlain に足していない");
  assert.ok(read("src/lib/observatory/reader.ts").includes("${sql.raw(asyncResultPublicSelectPlain())}"));
});

test("state の形: 行から 2 つの形を作る・欠けた列は 0", () => {
  const r = asyncResultPublicFromRow({
    settled_result_unseen_202: 3,
    settled_result_unseen_no_answer: "5",
    settled_accepted_202: 4,
    async_result_delivered: 1,
    async_result_pending: 2,
    async_result_not_followed: 1,
  });
  assert.deepEqual(r.settledResultUnseenByAnswer, { accepted202: 3, noAnswer: 5 });
  assert.equal(r.asyncResultFollow.settledAccepted202, 4);
  assert.equal(r.asyncResultFollow.delivered, 1);
  assert.equal(r.asyncResultFollow.gone, 0);
  assert.deepEqual(Object.keys(r.asyncResultFollow).sort(), ["settledAccepted202", ...ASYNC_RESULT_PUBLIC_BUCKETS].sort());
});

test("export: 既定は 21 列のまま・include=async_result だけ末尾に 2 列", () => {
  assert.equal(EXPORT_CSV_COLUMNS.length, 21);
  assert.equal((EXPORT_CSV_COLUMNS as readonly string[]).includes("async_result"), false);
  assert.deepEqual(ledgerExportCsvShape(false).columns, EXPORT_CSV_COLUMNS);
  const s = ledgerExportCsvShape(false, true);
  assert.deepEqual(s.columns, [...EXPORT_CSV_COLUMNS, ...EXPORT_CSV_COLUMNS_ASYNC_RESULT]);
  assert.match(s.extraSelectSql, /AS result_unseen, .* AS async_result$/s);
  assert.deepEqual([...EXPORT_CSV_INCLUDE_ALLOWED], ["erc8004_agent", "async_result", "endpoint_id"]);
});

test("文書: methodology・openapi・state の説明が同じ名前を持つ", () => {
  const meth = read("src/app/observatory/methodology/page.tsx");
  const api = read("docs/openapi.yaml");
  const state = read("src/app/api/v1/observatory/state/route.ts");
  for (const name of ["settledResultUnseenByAnswer", "asyncResultFollow", "settledAccepted202", "include=async_result", "result_unseen"]) {
    assert.ok(meth.includes(name), `methodology に ${name}`);
    assert.ok(api.includes(name), `openapi に ${name}`);
    assert.ok(state.includes(name), `state の説明に ${name}`);
  }
  for (const b of ASYNC_RESULT_PUBLIC_BUCKETS) {
    assert.ok(meth.includes(`<code>${b}</code>`), `methodology にバケツ ${b}`);
    assert.ok(api.includes(`${b}:`), `openapi にバケツ ${b}`);
  }
});

test("export route: include=async_result は 308 の正規化でも落とさない", async () => {
  const savedDb = process.env.DATABASE_URL;
  const savedProxy = process.env.PROXY_HEADER_SOURCE;
  delete process.env.DATABASE_URL;
  process.env.PROXY_HEADER_SOURCE = "generic";
  try {
    const { GET } = await import("@/app/api/v1/observatory/export.csv/route");
    const res = await GET(
      new NextRequest("https://vet402.com/api/v1/observatory/export.csv?days=0400&include=async_result", {
        headers: { "x-real-ip": "203.0.113.61" },
      }),
    );
    assert.equal(res.status, 308);
    const loc = new URL(res.headers.get("location") ?? "");
    assert.equal(loc.searchParams.get("days"), "366");
    assert.equal(loc.searchParams.get("include"), "async_result");
  } finally {
    if (savedDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = savedDb;
    if (savedProxy === undefined) delete process.env.PROXY_HEADER_SOURCE;
    else process.env.PROXY_HEADER_SOURCE = savedProxy;
  }
});

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("state と export が同じ行を数える（skipped: TEST_DATABASE_URL not set）", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);

  test("state と export が同じ行を数える・既存の公開の数は動かない", async () => {
    process.env.DATABASE_URL = TEST_DB;
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { getObservatoryStats } = await import("@/lib/observatory/reader");
    const { readLedgerExportRows } = await import("@/lib/observatory/ledger-export");
    const db = getDb()!;

    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: "unseen.example/api",
        resourceUrl: "https://unseen.example/api",
        network: "eip155:8453",
        method: "POST",
        payTo: `0x${"7".repeat(40)}`,
      })
      .returning();
    let seq = 0;
    const tx = () => `0x${(++seq).toString(16).padStart(64, "0")}`;
    const after = "2026-12-08T07:00:00.000Z";
    const before = "2026-12-08T05:00:00.000Z";
    const meta = (outcome: string, fetchedAt: string, delivered = false) => ({
      asyncResult: { fetchedAt, firstFetchedAt: fetchedAt, httpStatus: 200, bytes: 10, contentType: "application/json", attempts: 1, outcome, delivered, final: delivered },
    });
    type Seed = { status: string; http: number | null; tx?: boolean; m?: unknown; payloadNonEmpty?: boolean };
    const seeds: Seed[] = [
      { status: "settled", http: 200, tx: true }, // 届いた
      { status: "settled", http: 200, tx: true, payloadNonEmpty: false }, // 空本文 → settledNotDelivered
      { status: "settled", http: 502, tx: true }, // 5xx → settledNotDelivered
      { status: "settled", http: 422, tx: true }, // 保留（held）
      { status: "settled", http: null, tx: true }, // 応答なし
      { status: "settled", http: null, tx: true }, // 応答なし
      { status: "settled", http: 202, tx: true }, // 取りに行っていない
      { status: "settled", http: 202, tx: true, m: meta("delivered", after, true) },
      { status: "settled", http: 202, tx: true, m: meta("delivered", before, true) }, // 発効前 → not_followed・届いたにしない
      { status: "settled", http: 202, tx: true, m: meta("pending", after) },
      { status: "settled", http: 202, tx: true, m: meta("gone", after) },
      { status: "settled", http: 202, tx: true, m: meta("error", after) },
      { status: "settled", http: 202, tx: true, m: meta("unreachable", after) },
      { status: "settled", http: 202, tx: true, m: meta("failed", after) },
      { status: "settled", http: 202, tx: true, m: meta("refused", after) },
      { status: "settled", http: 202, tx: true, m: meta("unknown", after) },
      { status: "settled", http: 202, tx: true, m: meta("pending", "not-a-time") }, // 読めない時刻 → not_followed
      { status: "settled", http: 202, tx: true, m: { asyncResult: "x" } }, // 形が違う → not_followed
      { status: "settle_failed", http: 202 }, // settled でない → どこにも入らない
      { status: "settle_failed", http: 400 }, // 保留（unsettled_4xx）
    ];
    const t0 = Date.now() - 3600_000;
    for (const [i, s] of seeds.entries()) {
      await db.insert(schema.x402L1Purchases).values({
        endpointId: ep.id,
        status: s.status,
        httpStatusPaid: s.http,
        txHash: s.tx ? tx() : null,
        attemptedAt: new Date(t0 + i * 1000),
        network: "eip155:8453",
        spentUnits: "1000",
        amountUnits: "1000",
        ...(s.payloadNonEmpty !== undefined ? { payloadNonEmpty: s.payloadNonEmpty } : {}),
        ...(s.m !== undefined ? { rawResponseMeta: s.m as Record<string, unknown> } : {}),
      });
    }

    const stats = await getObservatoryStats();
    const l1 = stats.l1;
    // 既存の公開の数（この変更の前と同じ式）。
    assert.equal(l1.settled, 18);
    assert.equal(l1.delivered, 2, "200 と、発効後に取りに行って届いた 202 の 1 件");
    assert.equal(l1.inconclusiveSettled, 1);
    assert.equal(l1.settledResultUnseen, 13, "応答なし 2 + 届いていない 202 の 11");
    assert.equal(l1.settledNotDelivered, 2, "空本文と 5xx");
    // 足した数。
    assert.deepEqual(l1.settledResultUnseenByAnswer, { accepted202: 11, noAnswer: 2 });
    assert.deepEqual(l1.asyncResultFollow, {
      settledAccepted202: 12,
      delivered: 1,
      pending: 1,
      unknown: 1,
      failed: 1,
      gone: 1,
      error: 1,
      refused: 1,
      unreachable: 1,
      not_followed: 4,
    });
    const f = l1.asyncResultFollow;
    const sum = ASYNC_RESULT_PUBLIC_BUCKETS.reduce((a, b) => a + f[b], 0);
    assert.equal(sum, f.settledAccepted202);
    assert.equal(f.settledAccepted202 - f.delivered, l1.settledResultUnseenByAnswer.accepted202);
    assert.equal(l1.settledResultUnseenByAnswer.accepted202 + l1.settledResultUnseenByAnswer.noAnswer, l1.settledResultUnseen);
    assert.equal(l1.settled - l1.delivered - l1.inconclusiveSettled - l1.settledResultUnseen, l1.settledNotDelivered);

    // export.csv?include=async_result の行から同じ数を作る。
    const { rows, columns } = await readLedgerExportRows(db, { kind: "rolling_days", days: 366 }, { includeAsyncResult: true });
    assert.deepEqual(columns.slice(-2), ["result_unseen", "async_result"]);
    const unseen = rows.filter((r) => r.result_unseen === "true").length;
    assert.equal(unseen, l1.settledResultUnseen);
    assert.equal(rows.filter((r) => r.status !== "settled" && r.result_unseen !== null).length, 0, "settled でない行は空");
    for (const b of ASYNC_RESULT_PUBLIC_BUCKETS) {
      assert.equal(rows.filter((r) => r.async_result === b).length, f[b], `export の ${b}`);
    }
    assert.equal(rows.filter((r) => r.async_result !== null && !(r.status === "settled" && Number(r.http_status_paid) === 202)).length, 0);
    // 既定の export は 21 列のまま。
    const plain = await readLedgerExportRows(db, { kind: "rolling_days", days: 366 });
    assert.deepEqual(plain.columns, EXPORT_CSV_COLUMNS);
    assert.equal("async_result" in (plain.rows[0] ?? {}), false);
  });
}
