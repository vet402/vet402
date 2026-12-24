import { type MaxPerTxUsdResolution } from "./ceiling.js";
export declare function spendDirOffBlocksSummary(): string;
export declare function spendRulesSdkTooOldSummary(): string;
export declare function spendInfraNotice(code: string): string | undefined;
/** Name which cap fired. Never tell the model how to edit the rules file. */
export declare function spendRuleStoppedNote(spendRule: string | undefined, ceiling: MaxPerTxUsdResolution): string | undefined;
export declare function spendSummaryExtras(reasonCodes: string[], spendRule: string | undefined, ceiling: MaxPerTxUsdResolution): string[];
