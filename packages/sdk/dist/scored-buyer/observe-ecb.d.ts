import type { ScoredDayDeps } from "./run-day.js";
/**
 * Asks the European Central Bank's own 90-day file for the rate of one day. A file that answers is used for ten minutes.
 * One that does not is asked for again the next time.
 */
export declare function observeFromEcb(input: {
    fetch: typeof globalThis.fetch;
    nowMs: () => number;
}): ScoredDayDeps["observe"];
