import type { Ledger, LedgerFacts, LedgerOp, LedgerResult } from "./types.js";
/** What is left under a parent. Only a released child gives its amount back. Call it on a countable ledger. */
export declare function remainingUnder(ledger: Ledger, parent: string): bigint;
/** True when every field can be read and every parent covers its children. Nothing is allowed on any other ledger. */
export declare function isLedgerCountable(value: unknown): value is Ledger;
/**
 * One step on the ledger. It never changes its input. commit, settle_unknown and release_unstarted record what already
 * happened, so they pass after the mandate ends and need no clock.
 */
export declare function nestedLedgerApply(rawLedger: unknown, rawOp: LedgerOp, rawFacts: LedgerFacts): LedgerResult;
