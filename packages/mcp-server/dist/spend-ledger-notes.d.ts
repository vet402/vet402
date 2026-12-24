import { type MaxPerTxUsdResolution } from "./ceiling.js";
export declare function spendDirOffBlocksSummary(): string;
export declare function spendRulesSdkTooOldSummary(): string;
export declare function spendEnvMisconfiguredSummary(): string;
export declare function spendInfraNotice(code: string, busyFiles?: string[]): string | undefined;
/** Name which cap fired. Never tell the model how to edit the rules file or env. */
export declare function spendRuleStoppedNote(spendRule: string | undefined, ceiling: MaxPerTxUsdResolution, spendRuleCapUsd: number | undefined, reasonCodes: string[]): string | undefined;
export type SpendSummaryExtrasInput = {
    reasonCodes: string[];
    spendRule: string | undefined;
    ceiling: MaxPerTxUsdResolution;
    spendRuleCapUsd?: number;
    busyFiles?: string[];
};
export declare function spendSummaryExtras(input: SpendSummaryExtrasInput): string[];
