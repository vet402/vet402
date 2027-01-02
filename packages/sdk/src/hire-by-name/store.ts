import { nestedLedgerApply } from "./nested-ledger.js";
import type { LedgerFacts, LedgerOp, LedgerResult, LedgerStore } from "./types.js";

const MAX_TRIES = 5;

/** Applies one step and saves it. Only `ok: true` means that it was saved: nothing may be signed on any other answer. */
export async function applyOp(store: LedgerStore, op: LedgerOp, facts: LedgerFacts): Promise<LedgerResult> {
  try {
    for (let i = 0; i < MAX_TRIES; i += 1) {
      const ledger = await store.read();
      const result = nestedLedgerApply(ledger, op, facts);
      if (!result.ok) return result;
      if ((await store.compareAndSwap(result.ledger.rev - 1, result.ledger)) === true) return result;
    }
  } catch {
    // The store could not be read, or a write ended without an answer.
    return { ok: false, reason: "budget_uncountable" };
  }
  return { ok: false, reason: "ledger_busy" };
}
