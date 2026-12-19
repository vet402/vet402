// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-p1-3-spec-table.test.ts
// Spec v2.2 P1-3 §3.3 table: inputs × expected outputs. Literals only; not derived from implementation helpers.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  evaluateProtectBridgeUnavailable,
  evaluateProtectPlan,
  type ProtectPlanEvalInput,
} from "@/lib/protect/safe-pay-plan-protect";
import { protectUnavailableBody, protectUnavailableRetryable } from "@/lib/protect/protect-unavailable";
import { SAFE_PAY_PROTECT_REASON_CODES } from "@/lib/mcp/schemas";

const SPEC_PROTECT_REASON_CODES = [
  "eligible",
  "seller_not_registered",
  "warn_use_escrow",
  "warn_unprotected",
  "score_blocked",
  "session_uneconomic",
  "below_single_min",
  "above_lite_max",
] as const;

type SpecRow = {
  id: string;
  input: ProtectPlanEvalInput | "bridge";
  verdict: "ALLOW" | "WARN" | "BLOCK" | null;
  available: boolean;
  reason_code: (typeof SPEC_PROTECT_REASON_CODES)[number];
  protect_error_code: "E_SCORE_BLOCK" | "E_SESSION_UNECONOMIC" | "E_BELOW_SINGLE_MIN" | null;
  retryable: boolean | null;
  action_kind: "call_mcp_tool" | "call_sdk_protect_pay" | "call_standard_x402" | "select_alternative" | "abort";
  payment_kind: "call_sdk_protect_pay" | "call_standard_x402" | null;
  mode: "session-batch" | "single-order" | null;
  fee_estimate_basis: "single_order_exact" | "session_batch_1usd_target" | "unknown_price";
  unavailableReason: string | null;
};

const PLAN_URL = "https://seller.example/v1";

/** Spec-derived rows. Fail-closed rows use score_blocked because that is the only §3.3(e) code whose §3.3(b) steer is abort. */
const SPEC_TABLE: SpecRow[] = [
  {
    id: "S1 ALLOW registered 2.00 single-order",
    input: { recommendation: "ALLOW", registered: true, amountUsd: 2, planUrl: PLAN_URL },
    verdict: "ALLOW",
    available: true,
    reason_code: "eligible",
    protect_error_code: null,
    retryable: null,
    action_kind: "call_sdk_protect_pay",
    payment_kind: "call_sdk_protect_pay",
    mode: "single-order",
    fee_estimate_basis: "single_order_exact",
    unavailableReason: null,
  },
  {
    id: "S1 ALLOW registered 0.50 boundary single-order",
    input: { recommendation: "ALLOW", registered: true, amountUsd: 0.5, planUrl: PLAN_URL },
    verdict: "ALLOW",
    available: true,
    reason_code: "eligible",
    protect_error_code: null,
    retryable: null,
    action_kind: "call_sdk_protect_pay",
    payment_kind: "call_sdk_protect_pay",
    mode: "single-order",
    fee_estimate_basis: "single_order_exact",
    unavailableReason: null,
  },
  {
    id: "S1 ALLOW registered 5.00 boundary single-order",
    input: { recommendation: "ALLOW", registered: true, amountUsd: 5, planUrl: PLAN_URL },
    verdict: "ALLOW",
    available: true,
    reason_code: "eligible",
    protect_error_code: null,
    retryable: null,
    action_kind: "call_sdk_protect_pay",
    payment_kind: "call_sdk_protect_pay",
    mode: "single-order",
    fee_estimate_basis: "single_order_exact",
    unavailableReason: null,
  },
  {
    id: "S1 ALLOW registered 0.37 session-batch",
    input: { recommendation: "ALLOW", registered: true, amountUsd: 0.37, planUrl: PLAN_URL },
    verdict: "ALLOW",
    available: true,
    reason_code: "eligible",
    protect_error_code: null,
    retryable: null,
    action_kind: "call_sdk_protect_pay",
    payment_kind: "call_sdk_protect_pay",
    mode: "session-batch",
    fee_estimate_basis: "session_batch_1usd_target",
    unavailableReason: null,
  },
  {
    id: "S2 ALLOW unregistered 2.00",
    input: { recommendation: "ALLOW", registered: false, amountUsd: 2, planUrl: PLAN_URL },
    verdict: "ALLOW",
    available: false,
    reason_code: "seller_not_registered",
    protect_error_code: null,
    retryable: false,
    action_kind: "call_standard_x402",
    payment_kind: "call_standard_x402",
    mode: null,
    fee_estimate_basis: "single_order_exact",
    unavailableReason: "seller_not_registered",
  },
  {
    id: "S2 ALLOW unregistered amount unknown still S2",
    input: { recommendation: "ALLOW", registered: false, amountUsd: null, planUrl: PLAN_URL },
    verdict: "ALLOW",
    available: false,
    reason_code: "seller_not_registered",
    protect_error_code: null,
    retryable: false,
    action_kind: "call_standard_x402",
    payment_kind: "call_standard_x402",
    mode: null,
    fee_estimate_basis: "unknown_price",
    unavailableReason: "seller_not_registered",
  },
  {
    id: "S3 WARN registered 2.00 escrow",
    input: { recommendation: "WARN", registered: true, amountUsd: 2, planUrl: PLAN_URL },
    verdict: "WARN",
    available: true,
    reason_code: "warn_use_escrow",
    protect_error_code: null,
    retryable: null,
    action_kind: "call_sdk_protect_pay",
    payment_kind: "call_sdk_protect_pay",
    mode: "single-order",
    fee_estimate_basis: "single_order_exact",
    unavailableReason: null,
  },
  {
    id: "S3 WARN registered 0.37 session-batch",
    input: { recommendation: "WARN", registered: true, amountUsd: 0.37, planUrl: PLAN_URL },
    verdict: "WARN",
    available: true,
    reason_code: "warn_use_escrow",
    protect_error_code: null,
    retryable: null,
    action_kind: "call_sdk_protect_pay",
    payment_kind: "call_sdk_protect_pay",
    mode: "session-batch",
    fee_estimate_basis: "session_batch_1usd_target",
    unavailableReason: null,
  },
  {
    id: "S4 WARN unregistered 2.00",
    input: { recommendation: "WARN", registered: false, amountUsd: 2, planUrl: PLAN_URL },
    verdict: "WARN",
    available: false,
    reason_code: "warn_unprotected",
    protect_error_code: null,
    retryable: false,
    action_kind: "select_alternative",
    payment_kind: null,
    mode: null,
    fee_estimate_basis: "single_order_exact",
    unavailableReason: "warn_unprotected",
  },
  {
    id: "S4 WARN unregistered amount unknown still S4",
    input: { recommendation: "WARN", registered: false, amountUsd: null, planUrl: PLAN_URL },
    verdict: "WARN",
    available: false,
    reason_code: "warn_unprotected",
    protect_error_code: null,
    retryable: false,
    action_kind: "select_alternative",
    payment_kind: null,
    mode: null,
    fee_estimate_basis: "unknown_price",
    unavailableReason: "warn_unprotected",
  },
  {
    id: "S5 BLOCK registered 2.00",
    input: { recommendation: "BLOCK", registered: true, amountUsd: 2, planUrl: PLAN_URL },
    verdict: "BLOCK",
    available: false,
    reason_code: "score_blocked",
    protect_error_code: "E_SCORE_BLOCK",
    retryable: false,
    action_kind: "abort",
    payment_kind: null,
    mode: null,
    fee_estimate_basis: "unknown_price",
    unavailableReason: "score_blocked",
  },
  {
    id: "S5 BLOCK wins over catalog-out and unknown amount",
    input: {
      recommendation: "BLOCK",
      registered: false,
      amountUsd: null,
      notInCatalog: true,
      planUrl: PLAN_URL,
    },
    verdict: "BLOCK",
    available: false,
    reason_code: "score_blocked",
    protect_error_code: "E_SCORE_BLOCK",
    retryable: false,
    action_kind: "abort",
    payment_kind: null,
    mode: null,
    fee_estimate_basis: "unknown_price",
    unavailableReason: "score_blocked",
  },
  {
    id: "S6 ALLOW registered 6.00 above lite max",
    input: { recommendation: "ALLOW", registered: true, amountUsd: 6, planUrl: PLAN_URL },
    verdict: "ALLOW",
    available: false,
    reason_code: "above_lite_max",
    protect_error_code: null,
    retryable: false,
    action_kind: "call_standard_x402",
    payment_kind: "call_standard_x402",
    mode: null,
    fee_estimate_basis: "single_order_exact",
    unavailableReason: "above_lite_max",
  },
  {
    id: "S6 WARN registered 6.00 above lite max",
    input: { recommendation: "WARN", registered: true, amountUsd: 6, planUrl: PLAN_URL },
    verdict: "WARN",
    available: false,
    reason_code: "above_lite_max",
    protect_error_code: null,
    retryable: false,
    action_kind: "call_standard_x402",
    payment_kind: "call_standard_x402",
    mode: null,
    fee_estimate_basis: "single_order_exact",
    unavailableReason: "above_lite_max",
  },
  {
    id: "S6 ALLOW registered 0.20 force single batch-eligible one payment",
    input: {
      recommendation: "ALLOW",
      registered: true,
      amountUsd: 0.2,
      forceSingleOrder: true,
      planUrl: PLAN_URL,
    },
    verdict: "ALLOW",
    available: false,
    reason_code: "below_single_min",
    protect_error_code: "E_BELOW_SINGLE_MIN",
    retryable: false,
    action_kind: "call_sdk_protect_pay",
    payment_kind: "call_sdk_protect_pay",
    mode: null,
    fee_estimate_basis: "single_order_exact",
    unavailableReason: "below_single_min",
  },
  {
    id: "S6 ALLOW unregistered 0.20 force single standard only",
    input: {
      recommendation: "ALLOW",
      registered: false,
      amountUsd: 0.2,
      forceSingleOrder: true,
      planUrl: PLAN_URL,
    },
    verdict: "ALLOW",
    available: false,
    reason_code: "below_single_min",
    protect_error_code: "E_BELOW_SINGLE_MIN",
    retryable: false,
    action_kind: "call_standard_x402",
    payment_kind: "call_standard_x402",
    mode: null,
    fee_estimate_basis: "single_order_exact",
    unavailableReason: "below_single_min",
  },
  {
    id: "S6 ALLOW registered session uneconomic",
    input: {
      recommendation: "ALLOW",
      registered: true,
      amountUsd: 2,
      sessionEconomicOk: false,
      planUrl: PLAN_URL,
    },
    verdict: "ALLOW",
    available: false,
    reason_code: "session_uneconomic",
    protect_error_code: "E_SESSION_UNECONOMIC",
    retryable: true,
    action_kind: "call_standard_x402",
    payment_kind: "call_standard_x402",
    mode: null,
    fee_estimate_basis: "single_order_exact",
    unavailableReason: "session_uneconomic",
  },
  {
    id: "FC catalog-out null verdict abort",
    input: { recommendation: null, registered: true, amountUsd: 2, notInCatalog: true, planUrl: PLAN_URL },
    verdict: null,
    available: false,
    reason_code: "score_blocked",
    protect_error_code: null,
    retryable: false,
    action_kind: "abort",
    payment_kind: null,
    mode: null,
    fee_estimate_basis: "unknown_price",
    unavailableReason: "score_blocked",
  },
  {
    id: "FC catalog-out ALLOW registered must not be eligible",
    input: { recommendation: "ALLOW", registered: true, amountUsd: 2, notInCatalog: true, planUrl: PLAN_URL },
    verdict: "ALLOW",
    available: false,
    reason_code: "score_blocked",
    protect_error_code: null,
    retryable: false,
    action_kind: "abort",
    payment_kind: null,
    mode: null,
    fee_estimate_basis: "unknown_price",
    unavailableReason: "score_blocked",
  },
  {
    id: "FC in-catalog recommendation null abort",
    input: { recommendation: null, registered: true, amountUsd: 2, notInCatalog: false, planUrl: PLAN_URL },
    verdict: null,
    available: false,
    reason_code: "score_blocked",
    protect_error_code: null,
    retryable: false,
    action_kind: "abort",
    payment_kind: null,
    mode: null,
    fee_estimate_basis: "unknown_price",
    unavailableReason: "score_blocked",
  },
  {
    id: "FC unknown amount ALLOW registered abort",
    input: { recommendation: "ALLOW", registered: true, amountUsd: null, planUrl: PLAN_URL },
    verdict: "ALLOW",
    available: false,
    reason_code: "score_blocked",
    protect_error_code: null,
    retryable: false,
    action_kind: "abort",
    payment_kind: null,
    mode: null,
    fee_estimate_basis: "unknown_price",
    unavailableReason: "score_blocked",
  },
  {
    id: "FC unknown amount WARN registered abort",
    input: { recommendation: "WARN", registered: true, amountUsd: null, planUrl: PLAN_URL },
    verdict: "WARN",
    available: false,
    reason_code: "score_blocked",
    protect_error_code: null,
    retryable: false,
    action_kind: "abort",
    payment_kind: null,
    mode: null,
    fee_estimate_basis: "unknown_price",
    unavailableReason: "score_blocked",
  },
  {
    id: "FC registry bridge unavailable abort retryable",
    input: "bridge",
    verdict: null,
    available: false,
    reason_code: "score_blocked",
    protect_error_code: null,
    retryable: true,
    action_kind: "abort",
    payment_kind: null,
    mode: null,
    fee_estimate_basis: "unknown_price",
    unavailableReason: "bridge_unavailable",
  },
];

function paymentKindsOf(action_kind: string, sdk_call: unknown): string[] {
  const kinds: string[] = [];
  if (action_kind === "call_sdk_protect_pay" || sdk_call !== null) kinds.push("call_sdk_protect_pay");
  if (action_kind === "call_standard_x402") kinds.push("call_standard_x402");
  return [...new Set(kinds)];
}

test("SAFE_PAY_PROTECT_REASON_CODES matches spec §3.3(e) eight values", () => {
  assert.deepEqual([...SAFE_PAY_PROTECT_REASON_CODES], [...SPEC_PROTECT_REASON_CODES]);
});

test("unknown E_PROTECT_UNAVAILABLE reason is not retryable", () => {
  assert.equal(protectUnavailableRetryable("amount_unverified"), false);
  assert.equal(protectUnavailableRetryable("not_in_catalog"), false);
  assert.equal(protectUnavailableRetryable("unknown_reason"), false);
  assert.equal(protectUnavailableBody("session_uneconomic").retryable, true);
  assert.equal(protectUnavailableBody("bridge_unavailable").retryable, true);
  assert.equal(protectUnavailableBody("bridge_unavailable").retry_after_seconds, 30);
});

for (const row of SPEC_TABLE) {
  test(`spec table: ${row.id}`, () => {
    const out = row.input === "bridge" ? evaluateProtectBridgeUnavailable() : evaluateProtectPlan(row.input);
    if (row.input !== "bridge") {
      assert.equal(row.input.recommendation, row.verdict);
    }
    assert.equal(out.protect.available, row.available, row.id);
    assert.equal(out.protect.reason_code, row.reason_code, row.id);
    assert.ok(
      (SPEC_PROTECT_REASON_CODES as readonly string[]).includes(out.protect.reason_code),
      `${row.id} protect.reason_code must be one of the eight spec values`,
    );
    assert.equal(out.protect.protect_error_code, row.protect_error_code, row.id);
    assert.equal(out.protect.mode, row.mode, row.id);
    assert.equal(out.protect.fee_estimate_basis, row.fee_estimate_basis, row.id);
    assert.equal(out.next_action.action_kind, row.action_kind, row.id);
    assert.equal(out.unavailableReason, row.unavailableReason, row.id);

    const payments = paymentKindsOf(out.next_action.action_kind, out.next_action.sdk_call);
    assert.ok(payments.length <= 1, `${row.id} must emit at most one payment instruction, got ${payments.join(",")}`);
    if (row.payment_kind === null) {
      assert.equal(payments.length, 0, `${row.id} must not emit a payment instruction`);
      assert.equal(out.next_action.sdk_call, null);
    } else {
      assert.deepEqual(payments, [row.payment_kind]);
    }

    if (row.available) {
      assert.equal(row.retryable, null);
      assert.equal(out.next_action.protect_recommended, true);
      assert.ok(out.next_action.sdk_call);
      assert.deepEqual(Object.keys(out.next_action.sdk_call!).sort(), ["method", "mode", "package"]);
    } else {
      assert.equal(typeof row.retryable, "boolean");
      assert.equal(protectUnavailableRetryable(out.unavailableReason ?? ""), row.retryable);
      if (out.unavailableReason === "bridge_unavailable" || out.unavailableReason === "session_uneconomic") {
        const body = protectUnavailableBody(out.unavailableReason);
        assert.equal(body.retryable, row.retryable);
      } else if (out.unavailableReason) {
        assert.equal(protectUnavailableRetryable(out.unavailableReason), false);
      }
      assert.notEqual(out.protect.reason_code, "eligible");
      assert.notEqual(out.protect.reason_code, "warn_use_escrow");
    }

    if (row.action_kind === "call_sdk_protect_pay") {
      assert.equal(out.next_action.mcp_tool, null);
    }
    if (row.action_kind === "call_standard_x402" || row.action_kind === "select_alternative") {
      if (row.reason_code === "seller_not_registered" || row.reason_code === "warn_unprotected") {
        assert.equal(out.next_action.mcp_tool, "find_x402_sellers");
        assert.equal(out.next_action.mcp_args?.protect_supported, true);
        assert.equal(typeof out.next_action.mcp_args?.query, "string");
        assert.ok(String(out.next_action.mcp_args?.query).length >= 3);
      }
    }
    if (row.id.startsWith("FC ")) {
      assert.equal(out.protect.available, false);
      assert.equal(out.next_action.action_kind, "abort");
      assert.notEqual(out.protect.reason_code, "warn_unprotected");
      assert.notEqual(out.protect.reason_code, "seller_not_registered");
      assert.notEqual(out.protect.reason_code, "session_uneconomic");
    }
  });
}
