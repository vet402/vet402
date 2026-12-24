/**
 * Load spend rules from a owner-only JSON file. Stricter than {@link evaluateSpendRules}:
 * unknown fields refuse, and `maxPerDayUsd` is required.
 */
import type { SpendRules } from "./spend-rules.js";
export declare const SPEND_RULES_FILE_VERSION: 1;
export type SpendRulesFileFailure = "spend_rules_unreadable" | "spend_rules_invalid" | "spend_rules_missing";
export type SpendRulesFileLoadResult = {
    ok: true;
    rules: SpendRules;
} | {
    ok: false;
    code: SpendRulesFileFailure;
};
/** Parse and validate file bytes. Does not touch the filesystem. */
export declare function parseSpendRulesFileJson(parsed: unknown): SpendRules | null;
export type SpendRulesFileStat = {
    mode: number;
    uid: number;
    isFile: boolean;
};
/** Returns false when group or others may write, or the owner is neither the process user nor root. */
export declare function spendRulesFilePermissionsOk(stat: SpendRulesFileStat, processUid: number): boolean;
export declare function loadSpendRulesFile(path: string): Promise<SpendRulesFileLoadResult>;
