import type { ScoredDayDeps } from "./run-day.js";
/** Reads NWS observations from on-disk archive files. No network. */
export declare function observeFromArchive(input: {
    folder: string;
    nowMs: () => number;
}): ScoredDayDeps["observe"];
