import type { LedgerFacts, LedgerOp, LedgerResult, LedgerStore } from "./types.js";
/** Applies one step and saves it. Only `ok: true` means that it was saved: nothing may be signed on any other answer. */
export declare function applyOp(store: LedgerStore, op: LedgerOp, facts: LedgerFacts): Promise<LedgerResult>;
