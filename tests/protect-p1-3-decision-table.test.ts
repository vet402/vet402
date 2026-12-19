// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-p1-3-decision-table.test.ts
// Drive evaluateProtectPlan from the frozen P1-3 decision table. Expected values come from the table, not from implementation helpers.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  evaluateProtectBridgeUnavailable,
  evaluateProtectPlan,
  type ProtectPlanEval,
  type ProtectPlanEvalInput,
} from "@/lib/protect/safe-pay-plan-protect";
import { protectUnavailableRetryable } from "@/lib/protect/protect-unavailable";
import { PROTECT_P13_DECISION_TABLE, type ProtectP13DecisionRow } from "./fixtures/protect-p1-3-decision-table";

const PLAN_URL = "https://seller.example/v1";

type AmountAxis = "known" | "unknown" | "unverified";

type CaseInput = ProtectPlanEvalInput & {
  amountStatus?: AmountAxis;
  registryUnreadable?: boolean;
  liveQuoteUnavailable?: boolean;
};

type TableCase = {
  rowId: string;
  label: string;
  input: CaseInput;
};

function stripMd(value: string): string {
  return value.replace(/`/g, "").replace(/^"|"$/g, "");
}

function expectedProtectReason(row: ProtectP13DecisionRow, _input: CaseInput): string {
  return stripMd(row.protect_reason_code);
}

function rowById(id: string): ProtectP13DecisionRow {
  const row = PROTECT_P13_DECISION_TABLE.find((r) => r.id === id);
  assert.ok(row, id);
  return row!;
}

/** Spec §3.3(c) batchFeeFor, copied as integer 6-decimal units. Not imported from evaluateProtectPlan. */
function specBatchFeeBase(amountUsd: number): bigint {
  const amountBase = BigInt(Math.round(amountUsd * 1_000_000));
  const pct = (amountBase * 100n) / 10_000n;
  const cap = (amountBase * 1000n) / 10_000n;
  const floorMin = 10_000n;
  const want = pct > floorMin ? pct : floorMin;
  return want < cap ? want : cap;
}

function specFeeUsd(feeBase: bigint): string {
  const whole = feeBase / 1_000_000n;
  const frac = feeBase % 1_000_000n;
  return `${whole}.${frac.toString().padStart(6, "0")}`;
}

function amountAxisOf(input: CaseInput): AmountAxis {
  if (input.amountStatus) return input.amountStatus;
  if (input.amountUsd === null) return "unknown";
  return "known";
}

function expectedFee(row: ProtectP13DecisionRow, input: CaseInput): {
  basis: "single_order_exact" | "session_batch_1usd_target" | "unknown_price";
  usd: string | null;
  units: string | null;
} {
  const axis = amountAxisOf(input);
  const known = axis === "known" && input.amountUsd !== null;
  const basisCell = row.fee_estimate_basis;
  const feeCell = row.fee;

  if (row.id === "R02" || row.id === "R03" || row.id === "R04" || row.id === "R23") {
    return expectedFee(rowById("R01"), input);
  }
  if (row.id === "R24" || row.id === "R25" || row.id === "R26") {
    return { basis: "unknown_price", usd: null, units: null };
  }
  if (row.id === "R06") {
    return expectedFee(rowById("R05"), input);
  }

  if (basisCell === "`unknown_price`" || feeCell === "null") {
    return { basis: "unknown_price", usd: null, units: null };
  }
  if (basisCell === "`session_batch_1usd_target`") {
    return { basis: "session_batch_1usd_target", usd: "0.010000", units: "10000" };
  }
  if (basisCell === "`single_order_exact`" && feeCell === "`batchFeeFor`") {
    assert.ok(known && input.amountUsd !== null, `${row.id} representative amount must be known`);
    const units = specBatchFeeBase(input.amountUsd!);
    return { basis: "single_order_exact", usd: specFeeUsd(units), units: units.toString() };
  }
  if (known && input.amountUsd !== null) {
    const units = specBatchFeeBase(input.amountUsd);
    return { basis: "single_order_exact", usd: specFeeUsd(units), units: units.toString() };
  }
  return { basis: "unknown_price", usd: null, units: null };
}

function expectedMode(row: ProtectP13DecisionRow): "session-batch" | "single-order" | null {
  const mode = stripMd(row.mode);
  if (mode === "null") return null;
  if (mode === "session-batch" || mode === "single-order") return mode;
  throw new Error(`bad mode ${row.mode}`);
}

function expectedSdk(
  row: ProtectP13DecisionRow,
): { package: "@vet402/sdk"; method: "protect_pay"; mode: "session-batch" | "single-order" } | null {
  if (row.sdk_call === "無") return null;
  const mode = expectedMode(row);
  assert.ok(mode, `${row.id} sdk_call requires mode`);
  return { package: "@vet402/sdk", method: "protect_pay", mode: mode! };
}

function runCase(input: CaseInput): ProtectPlanEval {
  if (input.registryUnreadable) {
    return evaluateProtectBridgeUnavailable({
      recommendation: input.recommendation,
      amountUsd: input.amountUsd,
      amountStatus: input.amountStatus,
      forceSingleOrder: input.forceSingleOrder,
      sessionEconomicOk: input.sessionEconomicOk,
      notInCatalog: input.notInCatalog,
      planUrl: input.planUrl,
    });
  }
  return evaluateProtectPlan(input);
}

function paymentKinds(out: ProtectPlanEval): string[] {
  const kinds: string[] = [];
  if (out.next_action.action_kind === "call_sdk_protect_pay" || out.next_action.sdk_call !== null) {
    kinds.push("call_sdk_protect_pay");
  }
  if (out.next_action.action_kind === "call_standard_x402") kinds.push("call_standard_x402");
  return [...new Set(kinds)];
}

const CASES: TableCase[] = [
  {
    rowId: "R01",
    label: "BLOCK registered known 2.00",
    input: { recommendation: "BLOCK", registered: true, amountUsd: 2, planUrl: PLAN_URL, sessionEconomicOk: true },
  },
  {
    rowId: "R01",
    label: "BLOCK catalog-out unknown amount",
    input: {
      recommendation: "BLOCK",
      registered: false,
      amountUsd: null,
      amountStatus: "unknown",
      notInCatalog: true,
      planUrl: PLAN_URL,
    },
  },
  {
    rowId: "R01",
    label: "BLOCK known 0.05 still single_order_exact",
    input: { recommendation: "BLOCK", registered: true, amountUsd: 0.05, planUrl: PLAN_URL },
  },
  {
    rowId: "R02",
    label: "ALLOW catalog-out registered 2.00",
    input: {
      recommendation: "ALLOW",
      registered: true,
      amountUsd: 2,
      notInCatalog: true,
      planUrl: PLAN_URL,
      sessionEconomicOk: true,
    },
  },
  {
    rowId: "R02",
    label: "null verdict catalog-out",
    input: { recommendation: null, registered: true, amountUsd: 2, notInCatalog: true, planUrl: PLAN_URL },
  },
  {
    rowId: "R03",
    label: "in-catalog recommendation null 2.00",
    input: {
      recommendation: null,
      registered: true,
      amountUsd: 2,
      notInCatalog: false,
      planUrl: PLAN_URL,
      sessionEconomicOk: true,
    },
  },
  {
    rowId: "R04",
    label: "ALLOW registry unreadable 2.00",
    input: {
      recommendation: "ALLOW",
      registered: true,
      registryUnreadable: true,
      amountUsd: 2,
      notInCatalog: false,
      planUrl: PLAN_URL,
      sessionEconomicOk: true,
    },
  },
  {
    rowId: "R05",
    label: "ALLOW unregistered 0.05 force single",
    input: {
      recommendation: "ALLOW",
      registered: false,
      amountUsd: 0.05,
      forceSingleOrder: true,
      sessionEconomicOk: true,
      planUrl: PLAN_URL,
    },
  },
  {
    rowId: "R05",
    label: "ALLOW unregistered 6.00 stays S2",
    input: { recommendation: "ALLOW", registered: false, amountUsd: 6, planUrl: PLAN_URL, sessionEconomicOk: true },
  },
  {
    rowId: "R05",
    label: "ALLOW unregistered amount unknown stays S2",
    input: {
      recommendation: "ALLOW",
      registered: false,
      amountUsd: null,
      amountStatus: "unknown",
      planUrl: PLAN_URL,
    },
  },
  {
    rowId: "R06",
    label: "WARN unregistered 0.05",
    input: {
      recommendation: "WARN",
      registered: false,
      amountUsd: 0.05,
      forceSingleOrder: false,
      sessionEconomicOk: true,
      planUrl: PLAN_URL,
    },
  },
  {
    rowId: "R06",
    label: "WARN unregistered 0.20 force single stays S4",
    input: {
      recommendation: "WARN",
      registered: false,
      amountUsd: 0.2,
      forceSingleOrder: true,
      planUrl: PLAN_URL,
    },
  },
  {
    rowId: "R07",
    label: "ALLOW registered amount unknown",
    input: {
      recommendation: "ALLOW",
      registered: true,
      amountUsd: null,
      amountStatus: "unknown",
      planUrl: PLAN_URL,
      sessionEconomicOk: true,
    },
  },
  {
    rowId: "R08",
    label: "WARN registered amount unknown",
    input: {
      recommendation: "WARN",
      registered: true,
      amountUsd: null,
      amountStatus: "unknown",
      planUrl: PLAN_URL,
      sessionEconomicOk: true,
    },
  },
  {
    rowId: "R09",
    label: "ALLOW registered amount unverified",
    input: {
      recommendation: "ALLOW",
      registered: true,
      amountUsd: null,
      amountStatus: "unverified",
      planUrl: PLAN_URL,
      sessionEconomicOk: true,
    },
  },
  {
    rowId: "R10",
    label: "WARN registered amount unverified",
    input: {
      recommendation: "WARN",
      registered: true,
      amountUsd: null,
      amountStatus: "unverified",
      planUrl: PLAN_URL,
      sessionEconomicOk: true,
    },
  },
  {
    rowId: "R11",
    label: "ALLOW registered 6.00",
    input: { recommendation: "ALLOW", registered: true, amountUsd: 6, planUrl: PLAN_URL, sessionEconomicOk: true },
  },
  {
    rowId: "R12",
    label: "WARN registered 6.00",
    input: { recommendation: "WARN", registered: true, amountUsd: 6, planUrl: PLAN_URL, sessionEconomicOk: true },
  },
  {
    rowId: "R13",
    label: "ALLOW registered 0.05 force single",
    input: {
      recommendation: "ALLOW",
      registered: true,
      amountUsd: 0.05,
      forceSingleOrder: true,
      sessionEconomicOk: false,
      planUrl: PLAN_URL,
    },
  },
  {
    rowId: "R14",
    label: "WARN registered 0.05 force single",
    input: {
      recommendation: "WARN",
      registered: true,
      amountUsd: 0.05,
      forceSingleOrder: true,
      sessionEconomicOk: true,
      planUrl: PLAN_URL,
    },
  },
  {
    rowId: "R15",
    label: "ALLOW registered 0.05 session uneconomic",
    input: {
      recommendation: "ALLOW",
      registered: true,
      amountUsd: 0.05,
      forceSingleOrder: false,
      sessionEconomicOk: false,
      planUrl: PLAN_URL,
    },
  },
  {
    rowId: "R16",
    label: "WARN registered 0.05 session uneconomic",
    input: {
      recommendation: "WARN",
      registered: true,
      amountUsd: 0.05,
      forceSingleOrder: false,
      sessionEconomicOk: false,
      planUrl: PLAN_URL,
    },
  },
  {
    rowId: "R17",
    label: "ALLOW registered 2.00 session uneconomic",
    input: {
      recommendation: "ALLOW",
      registered: true,
      amountUsd: 2,
      sessionEconomicOk: false,
      planUrl: PLAN_URL,
    },
  },
  {
    rowId: "R18",
    label: "WARN registered 2.00 session uneconomic",
    input: {
      recommendation: "WARN",
      registered: true,
      amountUsd: 2,
      sessionEconomicOk: false,
      planUrl: PLAN_URL,
    },
  },
  {
    rowId: "R19",
    label: "ALLOW registered 0.05 session-batch",
    input: {
      recommendation: "ALLOW",
      registered: true,
      amountUsd: 0.05,
      forceSingleOrder: false,
      sessionEconomicOk: true,
      planUrl: PLAN_URL,
    },
  },
  {
    rowId: "R20",
    label: "WARN registered 0.37 session-batch",
    input: {
      recommendation: "WARN",
      registered: true,
      amountUsd: 0.37,
      forceSingleOrder: false,
      sessionEconomicOk: true,
      planUrl: PLAN_URL,
    },
  },
  {
    rowId: "R21",
    label: "ALLOW registered 2.00 single-order",
    input: {
      recommendation: "ALLOW",
      registered: true,
      amountUsd: 2,
      forceSingleOrder: true,
      sessionEconomicOk: true,
      planUrl: PLAN_URL,
    },
  },
  {
    rowId: "R22",
    label: "WARN registered 0.50 boundary single-order",
    input: {
      recommendation: "WARN",
      registered: true,
      amountUsd: 0.5,
      forceSingleOrder: false,
      sessionEconomicOk: true,
      planUrl: PLAN_URL,
    },
  },
  {
    rowId: "R23",
    label: "unrecognized recommendation UNKNOWN registered 2.00",
    input: {
      recommendation: "UNKNOWN" as ProtectPlanEvalInput["recommendation"],
      registered: true,
      amountUsd: 2,
      notInCatalog: false,
      planUrl: PLAN_URL,
      sessionEconomicOk: true,
    },
  },
  {
    rowId: "R24",
    label: "ALLOW registered known amount 0",
    input: {
      recommendation: "ALLOW",
      registered: true,
      amountUsd: 0,
      amountStatus: "known",
      planUrl: PLAN_URL,
      sessionEconomicOk: true,
    },
  },
  {
    rowId: "R25",
    label: "ALLOW registered live quote unavailable",
    input: {
      recommendation: "ALLOW",
      registered: true,
      amountUsd: null,
      amountStatus: "unknown",
      liveQuoteUnavailable: true,
      planUrl: PLAN_URL,
      sessionEconomicOk: true,
    },
  },
  {
    rowId: "R26",
    label: "ALLOW registered caller amount over 1e9",
    input: {
      recommendation: "ALLOW",
      registered: true,
      amountUsd: 1_000_000_001,
      planUrl: PLAN_URL,
      sessionEconomicOk: true,
    },
  },
  {
    rowId: "R25",
    label: "WARN registered live quote unavailable",
    input: {
      recommendation: "WARN",
      registered: true,
      amountUsd: null,
      amountStatus: "unknown",
      liveQuoteUnavailable: true,
      planUrl: PLAN_URL,
      sessionEconomicOk: true,
    },
  },
  {
    rowId: "R02",
    label: "WARN catalog-out registered 2.00",
    input: {
      recommendation: "WARN",
      registered: true,
      amountUsd: 2,
      notInCatalog: true,
      planUrl: PLAN_URL,
      sessionEconomicOk: true,
    },
  },
];

test("decision table has 26 rows and every row has at least one representative case", () => {
  assert.equal(PROTECT_P13_DECISION_TABLE.length, 26);
  const covered = new Set(CASES.map((c) => c.rowId));
  for (const row of PROTECT_P13_DECISION_TABLE) {
    assert.ok(covered.has(row.id), `${row.id} has no representative input`);
  }
});

for (const c of CASES) {
  test(`decision table ${c.rowId}: ${c.label}`, () => {
    const row = rowById(c.rowId);
    const out = runCase(c.input);
    const fee = expectedFee(row, c.input);
    const mode = expectedMode(row);
    const sdk = expectedSdk(row);
    const reason = expectedProtectReason(row, c.input);
    const nextReason = stripMd(row.next_reason_code);
    const action = stripMd(row.action_kind);
    const err = stripMd(row.protect_error_code);
    const available = row.available === "true";

    assert.equal(out.protect.available, available, `${c.rowId} available`);
    assert.equal(out.protect.mode, mode, `${c.rowId} mode`);
    assert.equal(out.protect.reason_code, reason, `${c.rowId} protect.reason_code`);
    assert.equal(out.protect.protect_error_code, err === "null" ? null : err, `${c.rowId} protect_error_code`);
    assert.equal(out.next_action.action_kind, action, `${c.rowId} action_kind`);
    assert.equal(out.next_action.reason_code, nextReason, `${c.rowId} next_action.reason_code`);
    assert.equal(out.protect.reason_code, out.next_action.reason_code, `${c.rowId} protect and next_action reason codes must match`);
    assert.deepEqual(out.next_action.sdk_call, sdk, `${c.rowId} sdk_call`);
    assert.equal(out.protect.fee_estimate_basis, fee.basis, `${c.rowId} fee_estimate_basis`);
    assert.equal(out.protect.fee_estimate_usd, fee.usd, `${c.rowId} fee_estimate_usd`);
    assert.equal(out.protect.fee_base_units, fee.units, `${c.rowId} fee_base_units`);
    assert.equal(out.protect.fee_payer, "seller_deducted");
    assert.equal(out.protect.session_batch_1usd_fee_usd, "0.010000");
    assert.equal(out.protect.session_budget_min_usd, "0.500000");
    assert.equal(out.protect.session_budget_max_usd, "5.000000");
    assert.equal(out.protect.sdk_package, "@vet402/sdk");
    assert.equal(out.protect.sdk_method, "protect_pay");

    if (available) {
      assert.equal(row.retryable, "n/a");
      assert.equal(out.unavailableReason, null);
      assert.equal(out.next_action.protect_recommended, true);
    } else {
      assert.equal(out.next_action.sdk_call, null, `${c.rowId} available=false must not emit sdk_call`);
      assert.equal(out.unavailableReason, nextReason === "invalid_amount_usd" ? "invalid_amount_usd" : nextReason, `${c.rowId} unavailableReason`);
      const retryable = row.retryable === "true";
      assert.equal(protectUnavailableRetryable(out.unavailableReason ?? ""), retryable, `${c.rowId} retryable`);
      assert.equal(out.next_action.protect_recommended, false);
    }

    const payments = paymentKinds(out);
    assert.ok(payments.length <= 1, `${c.rowId} must emit at most one payment instruction`);
    if (action === "abort" || action === "select_alternative") {
      assert.equal(payments.length, 0, `${c.rowId} abort/select_alternative is not a payment`);
    }
  });
}

test("h5-1 registry stop is bridge_unavailable not seller_not_registered (R04)", () => {
  const out = evaluateProtectBridgeUnavailable({
    recommendation: "ALLOW",
    amountUsd: 2,
    planUrl: PLAN_URL,
  });
  assert.equal(out.protect.reason_code, "bridge_unavailable");
  assert.notEqual(out.protect.reason_code, "seller_not_registered");
  assert.equal(out.next_action.reason_code, "bridge_unavailable");
  assert.equal(out.next_action.action_kind, "abort");
  assert.equal(protectUnavailableRetryable("bridge_unavailable"), true);
  assert.notEqual(out.next_action.action_kind, "call_standard_x402");
});

test("h5-2 unverified amount is amount_unverified not session_uneconomic (R09/R10)", () => {
  for (const recommendation of ["ALLOW", "WARN"] as const) {
    const out = evaluateProtectPlan({
      recommendation,
      registered: true,
      amountUsd: null,
      amountStatus: "unverified",
      planUrl: PLAN_URL,
    });
    assert.equal(out.protect.reason_code, "amount_unverified");
    assert.notEqual(out.protect.reason_code, "session_uneconomic");
    assert.equal(out.next_action.reason_code, "amount_unverified");
    assert.equal(out.unavailableReason, "amount_unverified");
    assert.equal(out.protect.fee_estimate_basis, "unknown_price");
    assert.equal(out.next_action.action_kind, "abort");
    assert.equal(out.next_action.sdk_call, null);
    assert.equal(out.protect.available, false);
  }
});

test("h5-3 catalog-out and missing verdict are not warn_unprotected (R02/R03)", () => {
  const catalogOut = evaluateProtectPlan({
    recommendation: "ALLOW",
    registered: true,
    amountUsd: 2,
    notInCatalog: true,
    planUrl: PLAN_URL,
  });
  assert.equal(catalogOut.protect.reason_code, "not_in_catalog");
  assert.equal(catalogOut.next_action.reason_code, "not_in_catalog");
  assert.notEqual(catalogOut.protect.reason_code, "warn_unprotected");
  assert.notEqual(catalogOut.protect.reason_code, "seller_not_registered");
  assert.equal(catalogOut.next_action.action_kind, "abort");

  const missing = evaluateProtectPlan({
    recommendation: null,
    registered: true,
    amountUsd: 2,
    notInCatalog: false,
    planUrl: PLAN_URL,
  });
  assert.equal(missing.protect.reason_code, "recommendation_unavailable");
  assert.equal(missing.next_action.reason_code, "recommendation_unavailable");
  assert.notEqual(missing.protect.reason_code, "warn_unprotected");
  assert.notEqual(missing.protect.reason_code, "seller_not_registered");
  assert.equal(missing.next_action.action_kind, "abort");
});
