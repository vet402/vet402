import type { FlowSnapshot, NextDecision, NextStep, PayPhase, PullPhase } from "./types.js";

/**
 * All 25 pairs. `ask_human` covers every pair with `unknown`, every pair where a transaction is on
 * its way, and every pair that cannot happen in order.
 * `return_to_owner` only when the money was pulled and the payment is known not to have been sent.
 * A pull that failed moved nothing, so there is nothing to return.
 */
const TABLE: Record<PullPhase, Record<PayPhase, NextStep>> = {
  none: {
    none: "pull",
    sent: "ask_human",
    settled: "ask_human",
    rejected_before_send: "ask_human",
    unknown: "ask_human",
  },
  sent: {
    none: "ask_human",
    sent: "ask_human",
    settled: "ask_human",
    rejected_before_send: "ask_human",
    unknown: "ask_human",
  },
  confirmed: {
    none: "pay",
    sent: "ask_human",
    settled: "done",
    rejected_before_send: "return_to_owner",
    unknown: "ask_human",
  },
  failed: {
    none: "ask_human",
    sent: "ask_human",
    settled: "ask_human",
    rejected_before_send: "ask_human",
    unknown: "ask_human",
  },
  unknown: {
    none: "ask_human",
    sent: "ask_human",
    settled: "ask_human",
    rejected_before_send: "ask_human",
    unknown: "ask_human",
  },
};

export function nextAfter(snapshot: FlowSnapshot & { pulledUnits?: bigint | "unknown" }): NextDecision {
  const row = TABLE[snapshot.pull];
  const step = row?.[snapshot.pay];
  if (step !== "pull" && step !== "pay" && step !== "done" && step !== "return_to_owner" && step !== "ask_human") {
    return { step: "ask_human" };
  }
  if (step !== "return_to_owner") return { step };
  const units = snapshot.pulledUnits;
  if (typeof units !== "bigint" || units <= 0n) return { step: "ask_human" };
  return { step: "return_to_owner", units };
}

/** Exposed for tests that pin all 25 rows. */
export function nextAfterTable(): Readonly<Record<PullPhase, Record<PayPhase, NextStep>>> {
  return TABLE;
}