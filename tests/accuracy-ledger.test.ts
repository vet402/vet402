import test from "node:test";
import assert from "node:assert/strict";
import { L1_PAID_UNDELIVERED_BLOCK } from "@/lib/decision/rules";
import {
  ACCURACY_LEDGER_MIN_SAMPLE,
  replayL1BlockForMonth,
  replayL1BlockTotal,
  type LedgerReplayRow,
} from "@/lib/accuracy-ledger/replay";
import { aggregateCorrections, aggregateDisputesFromPublicApi } from "@/lib/accuracy-ledger/corrections-disputes";
import { buildAccuracyLedger, documentJsonExcludesResourceKeys } from "@/lib/accuracy-ledger/build";
import type { CorrectionRow } from "@/lib/observatory/corrections";
import { EXPORT_CSV_COLUMNS } from "@/lib/observatory/export-columns";
import { serializeMonthlyLedgerExportBody } from "@/lib/observatory/monthly-freeze";

function row(partial: Partial<LedgerReplayRow> & Pick<LedgerReplayRow, "purchase_id" | "resource_key" | "attempted_at">): LedgerReplayRow {
  return {
    status: "settled",
    delivery: "not_established",
    ...partial,
  };
}

test("2 undelivered → block; next delivered", () => {
  const rows = [
    row({ purchase_id: "a1", resource_key: "s1", attempted_at: "2026-10-01T00:00:00Z", delivery: "not_established" }),
    row({ purchase_id: "a2", resource_key: "s1", attempted_at: "2026-10-02T00:00:00Z", delivery: "not_established" }),
    row({ purchase_id: "a3", resource_key: "s1", attempted_at: "2026-10-03T00:00:00Z", delivery: "delivered" }),
  ];
  const r = replayL1BlockForMonth(rows, new Map());
  assert.equal(r.blockEpisodes, 1);
  assert.equal(r.deliveredNext, 1);
  assert.equal(r.confirmedNext, 0);
  assert.equal(r.noNextYet, 0);
});

test("2 undelivered → block; next also undelivered", () => {
  const rows = [
    row({ purchase_id: "b1", resource_key: "s1", attempted_at: "2026-10-01T00:00:00Z" }),
    row({ purchase_id: "b2", resource_key: "s1", attempted_at: "2026-10-02T00:00:00Z" }),
    row({ purchase_id: "b3", resource_key: "s1", attempted_at: "2026-10-03T00:00:00Z", delivery: "no_body_observed" }),
  ];
  const r = replayL1BlockForMonth(rows, new Map());
  assert.equal(r.confirmedNext, 1);
  assert.equal(r.deliveredNext, 0);
});

test("2 undelivered → block; no next settled", () => {
  const rows = [
    row({ purchase_id: "c1", resource_key: "s1", attempted_at: "2026-10-01T00:00:00Z" }),
    row({ purchase_id: "c2", resource_key: "s1", attempted_at: "2026-10-02T00:00:00Z" }),
  ];
  const r = replayL1BlockForMonth(rows, new Map());
  assert.equal(r.noNextYet, 1);
});

test("delivery between undelivered resets the counter", () => {
  const rows = [
    row({ purchase_id: "d1", resource_key: "s1", attempted_at: "2026-10-01T00:00:00Z" }),
    row({ purchase_id: "d2", resource_key: "s1", attempted_at: "2026-10-02T00:00:00Z", delivery: "delivered" }),
    row({ purchase_id: "d3", resource_key: "s1", attempted_at: "2026-10-03T00:00:00Z" }),
  ];
  const r = replayL1BlockForMonth(rows, new Map());
  assert.equal(r.blockEpisodes, 0);
});

test("blank delivery on settled is unknown, not undelivered", () => {
  const rows = [
    row({ purchase_id: "e1", resource_key: "s1", attempted_at: "2026-10-01T00:00:00Z", delivery: "" }),
    row({ purchase_id: "e2", resource_key: "s1", attempted_at: "2026-10-02T00:00:00Z" }),
    row({ purchase_id: "e3", resource_key: "s1", attempted_at: "2026-10-03T00:00:00Z" }),
  ];
  const r = replayL1BlockForMonth(rows, new Map());
  assert.equal(r.unknownDelivery, 1);
  assert.equal(r.blockEpisodes, 1);
});

test("sellers do not mix", () => {
  const rows = [
    row({ purchase_id: "f1", resource_key: "s1", attempted_at: "2026-10-01T00:00:00Z" }),
    row({ purchase_id: "f2", resource_key: "s2", attempted_at: "2026-10-01T00:00:01Z", delivery: "delivered" }),
    row({ purchase_id: "f3", resource_key: "s1", attempted_at: "2026-10-02T00:00:00Z" }),
  ];
  const r = replayL1BlockForMonth(rows, new Map());
  assert.equal(r.blockEpisodes, 1);
  assert.equal(r.noNextYet, 1);
});

test("nextUndeliveredRate null below min sample", () => {
  const episodes: LedgerReplayRow[] = [];
  for (let i = 0; i < ACCURACY_LEDGER_MIN_SAMPLE - 1; i++) {
    episodes.push(
      row({
        purchase_id: `g${i}a`,
        resource_key: `seller-${i}`,
        attempted_at: `2026-10-${String(1 + i).padStart(2, "0")}T00:00:00Z`,
      }),
      row({
        purchase_id: `g${i}b`,
        resource_key: `seller-${i}`,
        attempted_at: `2026-10-${String(1 + i).padStart(2, "0")}T00:01:00Z`,
      }),
      row({
        purchase_id: `g${i}c`,
        resource_key: `seller-${i}`,
        attempted_at: `2026-10-${String(1 + i).padStart(2, "0")}T00:02:00Z`,
        delivery: "delivered",
      }),
    );
  }
  const r = replayL1BlockForMonth(episodes, new Map());
  assert.equal(r.blockEpisodes, ACCURACY_LEDGER_MIN_SAMPLE - 1);
  assert.equal(r.deliveredNext, ACCURACY_LEDGER_MIN_SAMPLE - 1);
  assert.equal(r.nextUndeliveredRate, null);
});

test("paidUndeliveredBlock follows rules import (3 changes threshold)", () => {
  const rows = [
    row({ purchase_id: "h1", resource_key: "s1", attempted_at: "2026-10-01T00:00:00Z" }),
    row({ purchase_id: "h2", resource_key: "s1", attempted_at: "2026-10-02T00:00:00Z" }),
  ];
  assert.equal(L1_PAID_UNDELIVERED_BLOCK, 2);
  const at2 = replayL1BlockForMonth(rows, new Map());
  assert.equal(at2.blockEpisodes, 1);
  const at3 = replayL1BlockForMonth(rows, new Map(), { paidUndeliveredBlock: 3 });
  assert.equal(at3.blockEpisodes, 0);
});

test("disabling last-delivery reset changes block episodes (regression guard)", () => {
  const rows = [
    row({ purchase_id: "i1", resource_key: "s1", attempted_at: "2026-10-01T00:00:00Z" }),
    row({ purchase_id: "i2", resource_key: "s1", attempted_at: "2026-10-02T00:00:00Z", delivery: "delivered" }),
    row({ purchase_id: "i3", resource_key: "s1", attempted_at: "2026-10-03T00:00:00Z" }),
  ];
  const withReset = replayL1BlockForMonth(rows, new Map());
  const withoutReset = replayL1BlockForMonth(rows, new Map(), { resetOnLastDelivery: false });
  assert.equal(withReset.blockEpisodes, 0);
  assert.equal(withoutReset.blockEpisodes, 1);
});

test("corrections aggregate by month and level", () => {
  const rows: CorrectionRow[] = [
    {
      id: "1",
      subject_type: "endpoint",
      subject_id: "e",
      level: "l0",
      before: {},
      after: {},
      reason: "dispute_remeasure",
      dispute_id: null,
      created_at: "2026-10-15 12:00:00+00",
      settlement_path: null,
    },
    {
      id: "2",
      subject_type: "purchase",
      subject_id: "p",
      level: "l1",
      before: {},
      after: {},
      reason: "settlement_backfill",
      dispute_id: null,
      created_at: "2026-11-01T00:00:00+00",
      settlement_path: "verified_settled",
    },
  ];
  const agg = aggregateCorrections(rows);
  assert.equal(agg["2026-10"]!.total, 1);
  assert.equal(agg["2026-10"]!.byLevel.l0, 1);
  assert.equal(agg["2026-11"]!.byLevel.l1, 1);
});

test("disputes without list timestamps cannot publish processing days", () => {
  const agg = aggregateDisputesFromPublicApi({ error: "invalid_request" });
  assert.equal(agg.byMonth, null);
  assert.equal(agg.processingDays.available, false);
});

test("CLI build excludes resource_key strings from JSON", async () => {
  const sellerA = "hidden-seller-a.example/path";
  const sellerB = "hidden-seller-b.example/path";
  const deliveryHeader =
    "purchase_id,delivery,delivery_reason\np-del,delivered,\np-u1,not_established,x\np-u2,not_established,y\n";
  const baseRow = {
    network: "eip155:8453",
    status: "settled",
    amount_units: "1",
    spent_units: "1",
    tx_hash: "",
    http_status_paid: 200,
    latency_ms: 1,
    l2_schema: "pass",
    held_reason: "",
    request_body: "none",
    request_body_sha256: "",
    settlement_source: "seller_claim",
    request_query: "",
    request_query_sha256: "",
    confirmed_units: "1",
    l2_reading: "pass",
    response_sha256: "abc",
    response_bytes: "12",
  };
  const freezeCsv = serializeMonthlyLedgerExportBody(
    [
      { ...baseRow, attempted_at: "2026-10-01T00:00:00Z", resource_key: sellerA, purchase_id: "p-u1", http_status_paid: 200, response_bytes: "0" },
      { ...baseRow, attempted_at: "2026-10-02T00:00:00Z", resource_key: sellerA, purchase_id: "p-u2", http_status_paid: 500, response_bytes: "0" },
      { ...baseRow, attempted_at: "2026-10-03T00:00:00Z", resource_key: sellerB, purchase_id: "p-del", response_bytes: "9" },
    ],
    EXPORT_CSV_COLUMNS,
  );

  const summary = {
    v: 1 as const,
    month: "2026-10",
    periodStart: "2026-10-01",
    periodEndExclusive: "2026-11-01",
    rowCount: 3,
    contentSha256: "abc",
    columns: EXPORT_CSV_COLUMNS,
    sort: ["attempted_at", "purchase_id"] as const,
    frozenAt: "2026-11-01T00:00:00.000Z",
  };

  const fetchFn: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("/reports/2026-10.json")) {
      return new Response(JSON.stringify(summary), { status: 200 });
    }
    if (url.includes("/reports/2026-10.csv")) {
      return new Response(freezeCsv, { status: 200 });
    }
    if (url.includes("/observatory/corrections")) {
      return new Response(JSON.stringify({ corrections: [], page: { nextCursor: null } }), { status: 200 });
    }
    if (url.includes("/observatory/disputes")) {
      return new Response(JSON.stringify({ error: "invalid_request" }), { status: 400 });
    }
    if (url.includes("/observatory/delivery.csv")) {
      return new Response(deliveryHeader, { status: 200, headers: { "x-vet402-truncated": "false" } });
    }
    return new Response("not found", { status: 404 });
  };

  const doc = await buildAccuracyLedger({
    months: ["2026-10"],
    origin: "https://vet402.test",
    fetchFn,
    deliveryCsvWithHeader: deliveryHeader,
    now: new Date("2026-11-02T00:00:00.000Z"),
  });

  assert.equal(doc.schema, "vet402.accuracy-ledger/1");
  assert.equal(documentJsonExcludesResourceKeys(doc, [sellerA, sellerB]), true);
  assert.ok(doc.months["2026-10"]!.blockEpisodes >= 1);
});

test("replayL1BlockTotal sums months", () => {
  const slice = (rows: LedgerReplayRow[]) => ({ rows, tailByResourceKey: new Map<string, LedgerReplayRow[]>() });
  const m1 = [
    row({ purchase_id: "t1", resource_key: "s", attempted_at: "2026-10-01T00:00:00Z" }),
    row({ purchase_id: "t2", resource_key: "s", attempted_at: "2026-10-02T00:00:00Z" }),
  ];
  const total = replayL1BlockTotal([slice(m1)]);
  assert.equal(total.blockEpisodes, 1);
});
// ---- 点検の指摘で足した試験（2026-11-30） ----
import { MONTHLY_FREEZE_COLUMNS_WITH_DELIVERY } from "@/lib/observatory/monthly-freeze";

test("a block point is counted once, not again for each later undelivered row", () => {
  const rows = [
    row({ purchase_id: "g1", resource_key: "s1", attempted_at: "2026-10-01T00:00:00Z" }),
    row({ purchase_id: "g2", resource_key: "s1", attempted_at: "2026-10-02T00:00:00Z" }),
    row({ purchase_id: "g3", resource_key: "s1", attempted_at: "2026-10-03T00:00:00Z" }),
    row({ purchase_id: "g4", resource_key: "s1", attempted_at: "2026-10-04T00:00:00Z" }),
  ];
  const r = replayL1BlockForMonth(rows, new Map());
  assert.equal(r.blockEpisodes, 1);
  assert.equal(r.confirmedNext, 1);
});

test("rows at the same second are ordered by purchase_id", () => {
  // 同じ秒: p-a（未配達）→ p-b（未配達）→ p-c（配達）。purchase_id の順なら BLOCK の次は配達。
  const rows = [
    row({ purchase_id: "p-c", resource_key: "s1", attempted_at: "2026-10-01T00:00:00Z", delivery: "delivered" }),
    row({ purchase_id: "p-b", resource_key: "s1", attempted_at: "2026-10-01T00:00:00Z" }),
    row({ purchase_id: "p-a", resource_key: "s1", attempted_at: "2026-10-01T00:00:00Z" }),
  ];
  const r = replayL1BlockForMonth(rows, new Map());
  assert.equal(r.blockEpisodes, 1);
  assert.equal(r.deliveredNext, 1);
});

test("the next row can come from the following month", () => {
  const rows = [
    row({ purchase_id: "h1", resource_key: "s1", attempted_at: "2026-10-30T00:00:00Z" }),
    row({ purchase_id: "h2", resource_key: "s1", attempted_at: "2026-10-31T00:00:00Z" }),
  ];
  const tail = new Map([["s1", [row({ purchase_id: "h3", resource_key: "s1", attempted_at: "2026-11-01T00:00:00Z", delivery: "delivered" })]]]);
  const r = replayL1BlockForMonth(rows, tail);
  assert.equal(r.deliveredNext, 1);
  assert.equal(r.noNextYet, 0);
});

function mockFetch(opts: { columns: readonly string[]; csv: string; deliveryTruncated?: boolean; seen?: string[] }): typeof fetch {
  return (async (input: unknown) => {
    const url = String(input);
    opts.seen?.push(url);
    if (url.includes("/reports/2026-11.json")) {
      return new Response(
        JSON.stringify({ v: 1, month: "2026-11", periodStart: "2026-11-01", periodEndExclusive: "2026-12-01", rowCount: 1, contentSha256: "x", columns: opts.columns, sort: ["attempted_at", "purchase_id"], frozenAt: "2026-12-01T10:30:00.000Z" }),
        { status: 200 },
      );
    }
    if (url.includes("/reports/2026-11.csv")) return new Response(opts.csv, { status: 200 });
    if (url.includes("/observatory/corrections")) return new Response(JSON.stringify({ corrections: [], page: { nextCursor: null } }), { status: 200 });
    if (url.includes("/observatory/disputes")) return new Response("{}", { status: 400 });
    if (url.includes("/observatory/delivery.csv")) {
      return new Response("purchase_id,delivery,delivery_reason\nq1,delivered,\n", {
        status: 200,
        headers: { "x-vet402-truncated": opts.deliveryTruncated ? "true" : "false" },
      });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

const novRow = {
  attempted_at: "2026-11-02T00:00:00Z", resource_key: "s.example/x", network: "eip155:8453", status: "settled", amount_units: "1", spent_units: "1",
  tx_hash: "", http_status_paid: 200, latency_ms: 1, l2_schema: "pass", held_reason: "", request_body: "none", request_body_sha256: "",
  settlement_source: "seller_claim", request_query: "", request_query_sha256: "", confirmed_units: "1", purchase_id: "q1", l2_reading: "pass",
  response_sha256: "abc", response_bytes: "12", delivery: "delivered", delivery_reason: "", payload_non_empty: "true",
};

test("a truncated delivery.csv stops the build when a freeze needs it", async () => {
  const csv = serializeMonthlyLedgerExportBody([novRow], EXPORT_CSV_COLUMNS);
  await assert.rejects(
    buildAccuracyLedger({ months: ["2026-11"], origin: "https://vet402.test", fetchFn: mockFetch({ columns: EXPORT_CSV_COLUMNS, csv, deliveryTruncated: true }) }),
    /truncated/,
  );
});

test("freezes with delivery columns do not read delivery.csv", async () => {
  const seen: string[] = [];
  const csv = serializeMonthlyLedgerExportBody([novRow], MONTHLY_FREEZE_COLUMNS_WITH_DELIVERY);
  const doc = await buildAccuracyLedger({
    months: ["2026-11"],
    origin: "https://vet402.test",
    fetchFn: mockFetch({ columns: MONTHLY_FREEZE_COLUMNS_WITH_DELIVERY, csv, deliveryTruncated: true, seen }),
  });
  assert.equal(seen.some((u) => u.includes("delivery.csv")), false);
  assert.equal(doc.months["2026-11"]!.unknownDelivery, 0);
});

// WO-12 publication: the committed public/data/accuracy-ledger.json is the CLI output, names no seller,
// and its counts add up. A change to the method text without rebuilding the file fails here.
test("public/data/accuracy-ledger.json matches the current method and definitions, adds up, and names no seller", async () => {
  const { readFileSync } = await import("node:fs");
  const { ACCURACY_LEDGER_DEFINITIONS } = await import("@/lib/accuracy-ledger/build");
  const { REPLAY_METHOD } = await import("@/lib/accuracy-ledger/replay");
  const text = readFileSync("public/data/accuracy-ledger.json", "utf8");
  const doc = JSON.parse(text) as {
    schema: string;
    method: string;
    definitions: Record<string, string>;
    minSample: number;
    months: Record<
      string,
      {
        blockEpisodes: number;
        confirmedNext: number;
        deliveredNext: number;
        noNextYet: number;
        unknownDelivery: number;
        nextUndeliveredRate: number | null;
      }
    >;
    total: {
      blockEpisodes: number;
      confirmedNext: number;
      deliveredNext: number;
      noNextYet: number;
      unknownDelivery: number;
      nextUndeliveredRate: number | null;
    };
    sources: { url: string; sha256: string }[];
  };
  assert.equal(doc.schema, "vet402.accuracy-ledger/1");
  assert.equal(doc.method, REPLAY_METHOD, "rebuild the file when the method text changes");
  assert.deepEqual(doc.definitions, ACCURACY_LEDGER_DEFINITIONS, "rebuild the file when the definitions change");
  assert.equal(doc.minSample, ACCURACY_LEDGER_MIN_SAMPLE);
  const months = Object.keys(doc.months);
  assert.ok(months.length >= 1 && months.every((m) => /^\d{4}-\d{2}$/.test(m)));
  // 2026-12-02 WO-12: 10月と11月を同じ再生で固定。BLOCK 点は月の中だけ。
  // 次の行は読んだ凍結の中だけ見るので、11月を足すと 10月の内訳は 46/1/54 から動く。
  // 2026-12-08.1: delivery_reason が no_http_status・http_202 の行（結果を見届けていない）を未配達でなく不明に数える。
  // 同じ凍結（2026-10.csv・2026-11.csv の sha256 は変わらない）で 10月は 101 → 67、合計は 121 → 85（旧の数は未配達に 202・応答なしを含んでいた）。
  // 2026-12-12: 公開 API から作り直した。BLOCK の内訳は同じ。10月の unknownDelivery は 195 → 184（合計 247 → 236）。
  const expectedMonths: typeof doc.months = {
    "2026-10": {
      blockEpisodes: 67,
      confirmedNext: 47,
      deliveredNext: 1,
      noNextYet: 19,
      unknownDelivery: 184,
      nextUndeliveredRate: 97.9,
    },
    "2026-11": {
      blockEpisodes: 18,
      confirmedNext: 7,
      deliveredNext: 0,
      noNextYet: 11,
      unknownDelivery: 52,
      nextUndeliveredRate: null,
    },
  };
  const expectedTotal: typeof doc.total = {
    blockEpisodes: 85,
    confirmedNext: 54,
    deliveredNext: 1,
    noNextYet: 30,
    unknownDelivery: 236,
    nextUndeliveredRate: 98.2,
  };
  assert.deepEqual(doc.months, expectedMonths);
  assert.deepEqual(doc.total, expectedTotal);
  const urls = new Set(doc.sources.map((s) => s.url));
  for (const month of ["2026-10", "2026-11"]) {
    assert.ok(urls.has(`https://vet402.com/api/v1/reports/${month}.json`), month);
    assert.ok(urls.has(`https://vet402.com/api/v1/reports/${month}.csv`), month);
  }
  const sum = { blockEpisodes: 0, confirmedNext: 0, deliveredNext: 0, noNextYet: 0 };
  for (const m of months) {
    const c = doc.months[m]!;
    assert.equal(c.confirmedNext + c.deliveredNext + c.noNextYet, c.blockEpisodes, `${m}: outcomes add up to BLOCK points`);
    sum.blockEpisodes += c.blockEpisodes;
    sum.confirmedNext += c.confirmedNext;
    sum.deliveredNext += c.deliveredNext;
    sum.noNextYet += c.noNextYet;
  }
  assert.deepEqual(
    { blockEpisodes: doc.total.blockEpisodes, confirmedNext: doc.total.confirmedNext, deliveredNext: doc.total.deliveredNext, noNextYet: doc.total.noNextYet },
    sum,
  );
  // Only vet402's own public URLs, each with a sha256, and no seller host anywhere in the text.
  assert.ok(doc.sources.length > 0);
  for (const s of doc.sources) {
    assert.equal(new URL(s.url).host, "vet402.com", s.url);
    assert.match(s.sha256, /^[0-9a-f]{64}$/);
  }
  const hosts = new Set([...text.matchAll(/https?:\/\/([^/"\s]+)/g)].map((m) => m[1]));
  assert.deepEqual([...hosts], ["vet402.com"]);
  assert.doesNotMatch(text, /resource_key"\s*:/, "no resource_key field");
});
