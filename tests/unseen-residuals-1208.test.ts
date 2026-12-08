// ============================================================
// 2026-12-08.1 の残り: 結果を見届けていない行（settled の 202 Accepted と HTTP なし）を、
// 率の分母と「届かなかった」から外し、別に数える。各面の純関数をここで固定する。
// DB を通す面は tests/unseen-residuals-1208.pg.test.ts。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { PgDialect } from "drizzle-orm/pg-core";
import { deliveredRates, L1_DELIVERED_SHARE_FORMULA } from "@/lib/observatory/delivered-rates";
import { buildOpsDeliveredRates } from "@/lib/dashboard/ops-card";
import { deliveryRateOrNull, DELIVERY_BY_PROTOCOL_MIN_SAMPLE as MIN } from "@/lib/observatory/delivery-by-protocol";
import { lowestChainShareLine } from "@/lib/observatory/home-example";
import { replayL1BlockForMonth, type LedgerReplayRow } from "@/lib/accuracy-ledger/replay";
import { buildRecordSides, buildSellerBoard, recordPageNoindex, type LatestRow } from "@/lib/sellers/board";
import type { SellerRowFacts } from "@/lib/sellers/fix-modes";
import { deliveredSetCandidatesSql, DELIVERED_SET_RULE_VERSION } from "@/lib/benchmark/delivered-set";
import { settledResultUnseenPredicate } from "@/lib/observatory/delivery";
import { retestOutcomeSentence } from "@/app/sellers/[host]/RetestRequestsSection";

const TX = `0x${"ab".repeat(32)}`;
let seq = 0;
function row(p: Partial<SellerRowFacts>): SellerRowFacts {
  seq++;
  return {
    endpointId: `ep-${seq}`,
    status: "settled",
    httpStatusPaid: 200,
    txHash: `${TX.slice(0, -4)}${String(seq).padStart(4, "0")}`,
    attemptedAt: "2026-12-07T12:00:00Z",
    network: "eip155:8453",
    method: "GET",
    meta: null,
    schema: null,
    unpaidStatus: null,
    selection: null,
    verifyReason: null,
    payloadNonEmpty: true,
    ...p,
  } as SellerRowFacts;
}

test("state l1Rates v2: 3 つの分母のどれからも結果を見届けていない行を外す", () => {
  assert.equal(L1_DELIVERED_SHARE_FORMULA, "ratio-pct1-v2");
  const r = deliveredRates({ attempts: 100, delivered: 40, inconclusive: 10, awaitingReread: 0, settledResultUnseen: 10 });
  assert.deepEqual(r.denominators, { attempts: 90, notHeld: 80, finalOutcome: 80, resultUnseen: 10 });
  assert.equal(r.deliveredOfNotHeldPct, 50);
  assert.equal(r.deliveredOfFinalOutcomePct, 50);
});

test("運用画面と state の分母は同じ（ずれを残さない）", () => {
  for (const l1 of [
    { attempts: 100, delivered: 40, inconclusive: 10, awaitingReread: 3, settledResultUnseen: 10 },
    { attempts: 7, delivered: 0, inconclusive: 7, awaitingReread: 0, settledResultUnseen: 0 },
    { attempts: 0, delivered: 0, inconclusive: 0, awaitingReread: 0, settledResultUnseen: 0 },
  ]) {
    const s = deliveredRates(l1);
    const o = buildOpsDeliveredRates(l1);
    assert.deepEqual(o.denominators, s.denominators);
    assert.equal(o.deliveredOfAttemptsPct, s.deliveredOfAttemptsPct);
    assert.equal(o.deliveredOfNotHeldPct, s.deliveredOfNotHeldPct);
    assert.equal(o.deliveredOfFinalOutcomePct, s.deliveredOfFinalOutcomePct);
  }
});

test("運用画面: 3 つの分母のどれからも結果を見届けていない行を外し、届かなかったにも入れない", () => {
  const r = buildOpsDeliveredRates({ attempts: 100, delivered: 40, inconclusive: 10, awaitingReread: 0, settledResultUnseen: 10 });
  assert.deepEqual(r.denominators, { attempts: 90, notHeld: 80, finalOutcome: 80, resultUnseen: 10 });
  assert.equal(r.deliveredOfNotHeldPct, 50);
  assert.equal(r.notDeliveredOfNotHeldPct, 50);
  assert.equal(r.notDeliveredOfFinalOutcomePct, 50);
});

test("支払いの方式ごとの率: 分母は settled − 見届けていない分", () => {
  // settled = MIN*2、うち MIN が見届けていない。届いたのは MIN/2 → 率 0.5（見届けていない分を分母に残すと 0.25）。
  assert.equal(deliveryRateOrNull(MIN / 2, MIN * 2, MIN), 0.5);
  assert.equal(deliveryRateOrNull(0, MIN, MIN), null, "判定できる行が無ければ率を出さない");
});

test("ホームのチェーンごとの最低の率: 分母から見届けていない分を外す", () => {
  const line = lowestChainShareLine([
    { label: "A", settled: 200, delivered: 90, inconclusiveSettled: 0, settledResultUnseen: 100 },
    { label: "B", settled: 200, delivered: 120, inconclusiveSettled: 0, settledResultUnseen: 0 },
  ]);
  // A は 90/100 = 90%、B は 120/200 = 60%。見届けていない分を分母に残すと A が 45% で最低になる。
  assert.match(line, /B, 120 of 200/);
});

test("精度台帳の再生: 202 と HTTP なしの行は「次も届かなかった」ではなく不明として飛ばす", () => {
  const rows: LedgerReplayRow[] = [
    { attempted_at: "2026-11-01T00:00:00Z", purchase_id: "a", resource_key: "k/api", status: "settled", delivery: "no_body_observed", delivery_reason: "http_5xx" },
    { attempted_at: "2026-11-02T00:00:00Z", purchase_id: "b", resource_key: "k/api", status: "settled", delivery: "not_established", delivery_reason: "http_202" },
    { attempted_at: "2026-11-03T00:00:00Z", purchase_id: "c", resource_key: "k/api", status: "settled", delivery: "not_established", delivery_reason: "no_http_status" },
    { attempted_at: "2026-11-04T00:00:00Z", purchase_id: "d", resource_key: "k/api", status: "settled", delivery: "delivered" },
  ];
  const c = replayL1BlockForMonth(rows, new Map(), { paidUndeliveredBlock: 1, minSample: 1 });
  assert.equal(c.blockEpisodes, 1);
  assert.equal(c.deliveredNext, 1, "BLOCK の次に判定できた行は d（届いた）");
  assert.equal(c.confirmedNext, 0);
});

test("記録頁: 見届けていない行は undelivered に入れず resultUnseen に数え、noindex の理由にしない", () => {
  const now = Date.parse("2026-12-08T00:00:00Z");
  const sides = buildRecordSides(
    [row({ httpStatusPaid: 200 }), row({ httpStatusPaid: 202, payloadNonEmpty: null }), row({ httpStatusPaid: null, payloadNonEmpty: null })],
    now,
  );
  assert.equal(sides.undelivered, 0);
  assert.equal(sides.resultUnseen, 2);
  assert.equal(recordPageNoindex("pass", sides, now), false);
  const failed = buildRecordSides([row({ httpStatusPaid: 200 }), row({ httpStatusPaid: 500, payloadNonEmpty: null })], now);
  assert.equal(failed.undelivered, 1);
  assert.equal(recordPageNoindex("pass", failed, now), true);
});

test("直す順の板: 最新が見届けていない行の出品は result_unseen の組に入り、resultUnseen に数える", () => {
  const latest: LatestRow[] = [
    { ...row({ httpStatusPaid: 202, payloadNonEmpty: null }), host: "unseen.example" },
    { ...row({ httpStatusPaid: null, payloadNonEmpty: null }), host: "noanswer.example" },
  ];
  const board = buildSellerBoard(
    [
      { host: "unseen.example", listings: 1 },
      { host: "noanswer.example", listings: 1 },
    ],
    latest,
    "2026-12-08T00:00:00Z",
  );
  const group = board.groups.find((g) => g.key === "result_unseen");
  assert.ok(group, "result_unseen の組がある");
  assert.equal(group.listings, 2);
  assert.equal(board.totals.resultUnseen, 2);
  for (const g of board.groups) if (g.key !== "result_unseen") assert.equal(g.listings, 0, g.key);
});

test("届いた売り手の集合（benchmark）: judged_settled から見届けていない行を引く（規則の版 2）", () => {
  assert.equal(DELIVERED_SET_RULE_VERSION, 2);
  const text = new PgDialect().sqlToQuery(deliveredSetCandidatesSql()).sql;
  assert.ok(text.includes(settledResultUnseenPredicate("p")));
});

test("測り直しの頁: 202 と HTTP なしは「届かなかった」と書かず、取りに行って届いた 202 は届いたと書く", () => {
  const base = { endpointId: "e", attemptedAt: "2026-12-08T07:00:00Z", status: "settled" };
  assert.match(retestOutcomeSentence({ ...base, httpStatusPaid: 202, delivered: false }), /did not see the result/);
  assert.match(retestOutcomeSentence({ ...base, httpStatusPaid: null, delivered: false }), /did not see the result/);
  assert.match(retestOutcomeSentence({ ...base, httpStatusPaid: 202, delivered: true }), /fetched the result and found it complete/);
  assert.match(retestOutcomeSentence({ ...base, httpStatusPaid: 500, delivered: false }), /does not count as delivered/);
});
