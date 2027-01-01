import type { FlowSnapshot, NextStep, PayPhase, PullPhase } from "./types.js";
export declare function nextAfter(snapshot: FlowSnapshot): NextStep;
/** Exposed for tests that pin all 25 rows. */
export declare function nextAfterTable(): Readonly<Record<PullPhase, Record<PayPhase, NextStep>>>;
