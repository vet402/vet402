import { readFileSync } from "node:fs";
// demand_shape: 情報のみ。判定・スコアには使わない。
import { test } from "node:test";
import assert from "node:assert/strict";
import { demandShapeOf, DEMAND_SHAPE_NOTE } from "@/lib/settlements/demand-shape";
import { assembleSellerFacts, type ProbeInput, type PurchaseInput } from "@/lib/decision/seller-facts";
import { decidePayer } from "@/lib/decision/rules";
import type { SellerFacts } from "@/lib/decision/types";
import type { L1Timeline } from "@/lib/decision/rules";

const probes: ProbeInput[] = [{ probedAt: "2026-11-01T00:00:00Z", verdict: "pass", dialect: "v2", failReason: null, priceAmount: "declared", priceAsset: null, payTo: "declared" }];
const purchases: PurchaseInput[] = [
  {
    attemptedAt: "2026-11-02T00:00:00Z",
    status: "settled",
    latencyMs: 100,
    httpStatusPaid: 200,
    payloadNonEmpty: true,
    l2Schema: "match",
    txHash: "0x1",
    network: "eip155:8453",
  },
];

const baseInput = {
  probes,
  purchases,
  settlements30d: { raw: 3, real: 3, test: 0, uniquePayersReal: 3 },
  payees: ["eip155:8453:0xpayee"],
  declaredSchema: { type: "object" },
  lastAttemptAt: "2026-11-02T00:00:00Z",
};

test("vet402 test 行は demand_shape の母集団に入らず excluded に数える", () => {
  const realOnly = [
    { payer: "a", amountUnits: 50n, n: 1 },
    { payer: "b", amountUnits: 30n, n: 1 },
    { payer: "c", amountUnits: 20n, n: 1 },
  ];
  const withTest = demandShapeOf(realOnly, 2);
  assert.equal(withTest.distinct_payers, 3);
  assert.equal(withTest.settlements, 3);
  assert.equal(withTest.excluded_vet402_settlements, 2);
  assert.equal(withTest.hhi, 0.38);
  assert.equal(withTest.top_payer_amount_share, 0.5);

  const assembled = assembleSellerFacts({
    ...baseInput,
    settlements30d: { raw: 5, real: 3, test: 2, uniquePayersReal: 3 },
    demandShapeRows: realOnly,
  });
  assert.deepEqual(assembled.demand_shape, withTest);
});

test("手計算: 金額 [50,30,20] で hhi 0.38・top 0.5", () => {
  const shape = demandShapeOf(
    [
      { payer: "p1", amountUnits: 50n, n: 1 },
      { payer: "p2", amountUnits: 30n, n: 1 },
      { payer: "p3", amountUnits: 20n, n: 1 },
    ],
    0,
  );
  assert.equal(shape.basis, "amount");
  assert.equal(shape.hhi, 0.38);
  assert.equal(shape.top_payer_amount_share, 0.5);
  assert.equal(shape.repeat_payer_share, 0);
});

test("0 件で比率は null", () => {
  const shape = demandShapeOf([], 0);
  assert.equal(shape.settlements, 0);
  assert.equal(shape.top_payer_amount_share, null);
  assert.equal(shape.hhi, null);
  assert.equal(shape.repeat_payer_share, null);
  assert.equal(shape.note, DEMAND_SHAPE_NOTE);
});

test("repeat_payer_share: 2 回以上払った支払者の割合", () => {
  const shape = demandShapeOf(
    [
      { payer: "a", amountUnits: 10n, n: 3 },
      { payer: "b", amountUnits: 10n, n: 1 },
    ],
    0,
  );
  assert.equal(shape.repeat_payer_share, 0.5);
});

test("金額が無い行があれば basis count", () => {
  const shape = demandShapeOf(
    [
      { payer: "a", amountUnits: null, n: 2 },
      { payer: "b", amountUnits: 100n, n: 2 },
    ],
    0,
  );
  assert.equal(shape.basis, "count");
  assert.equal(shape.hhi, 0.5);
  assert.equal(shape.top_payer_amount_share, 0.5);
});

test("decidePayer は demand_shape を読まない", () => {
  const timeline: L1Timeline = {
    n_counted: 1,
    n_paid_undelivered: 0,
    n_paid_undelivered_since_delivery: 0,
    n_paid_undelivered_seller_side_since_delivery: 0,
    n_settlement_unknown_since_delivery: 0,
    latest_counted: { at: "2026-11-02T00:00:00Z", delivered: true },
    last_delivered_at: "2026-11-02T00:00:00Z",
    last_signed_attempt_at: "2026-11-02T00:00:00Z",
  };
  const baseline = assembleSellerFacts(
    {
      ...baseInput,
      demandShapeRows: [{ payer: "x", amountUnits: 100n, n: 1 }],
    },
    { l1Timeline: timeline },
  );
  const extreme: SellerFacts = {
    ...baseline,
    demand_shape: {
      window_days: 30,
      distinct_payers: 1,
      settlements: 1000,
      top_payer_amount_share: 1,
      hhi: 1,
      repeat_payer_share: 1,
      excluded_vet402_settlements: 0,
      basis: "amount",
      note: DEMAND_SHAPE_NOTE,
    },
  };
  const d0 = decidePayer(baseline, { l1Timeline: timeline });
  const shapes: (SellerFacts["demand_shape"] | undefined)[] = [
    extreme.demand_shape,
    { ...extreme.demand_shape!, distinct_payers: 500, top_payer_amount_share: 0.01, hhi: 0.002, repeat_payer_share: 0 },
    { ...extreme.demand_shape!, distinct_payers: 0, settlements: 0, top_payer_amount_share: null, hhi: null, repeat_payer_share: null },
    null,
    undefined,
  ];
  for (const demand_shape of shapes) {
    const d1 = decidePayer({ ...baseline, demand_shape }, { l1Timeline: timeline });
    assert.equal(d1.recommendation, d0.recommendation);
    assert.deepEqual(d1.reason_codes, d0.reason_codes);
  }
});

test("the decision rules and the decision assembly do not read demand_shape", () => {
  for (const f of ["src/lib/decision/rules.ts", "src/lib/decision/decide.ts", "src/lib/decision/reason-codes.ts"]) {
    const src = readFileSync(f, "utf8");
    assert.ok(!src.includes("demand_shape") && !src.includes("demandShape"), `${f} reads demand_shape`);
  }
});