import { type MaxPerTxUsdResolution } from "./ceiling.js";
import type { BalanceShortfall } from "@vet402/sdk";
import type { SpendLedgerSetup } from "./spend-ledger-env.js";
export declare function spendDirOffBlocksSummary(): string;
export declare function spendRulesSdkTooOldSummary(): string;
export declare function spendEnvMisconfiguredSummary(): string;
export declare function spendDirEnvMisconfiguredSummary(): string;
export declare function spendInfraNotice(code: string, busyFiles?: string[]): string | undefined;
export type SpendLedgerEarlyRefusal = {
    reasonCode: string;
    summary: string;
};
export declare function spendLedgerPeekNoticeReasonCodes(setup: SpendLedgerSetup): string[];
export declare function spendLedgerEarlyRefusal(setup: SpendLedgerSetup): SpendLedgerEarlyRefusal | null;
/** Name which cap fired. Never tell the model how to edit the rules file or env. */
export declare function spendRuleStoppedNote(spendRule: string | undefined, ceiling: MaxPerTxUsdResolution, spendRuleCapUsd: number | undefined, reasonCodes: string[], toolCapFieldName?: string): string | undefined;
/** What to tell the owner when the wallet holds less than the price. */
export declare function balanceShortfallSummary(s: BalanceShortfall): string;
export type SpendSummaryExtrasInput = {
    reasonCodes: string[];
    spendRule: string | undefined;
    ceiling: MaxPerTxUsdResolution;
    spendRuleCapUsd?: number;
    busyFiles?: string[];
    /** Tool input field name when {@link MaxPerTxUsdResolution.effectiveSource} is `tool_input`. */
    toolCapFieldName?: string;
};
export declare function spendSummaryExtras(input: SpendSummaryExtrasInput): string[];
