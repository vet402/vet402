import type { SpendLedger, SpendLedgerCallStart } from "@vet402/sdk";
export declare const SPEND_DIR_ENV = "VET402_SPEND_DIR";
export declare const SPEND_RULES_ENV = "VET402_SPEND_RULES";
/** Tests only: override `~/.vet402` for default spend-rules and spend-dir paths. Not documented for operators. */
export declare const SPEND_TEST_HOME_ENV = "VET402_TEST_SPEND_RULES_HOME";
export declare const SPEND_ENV_MISCONFIG_NOTICE = "The spend rules configuration could not be read. The owner sets spending limits. This server did not sign.";
export declare const SPEND_DIR_ENV_MISCONFIG_NOTICE = "The spend ledger directory configuration could not be read. The owner sets spending limits. This server did not sign.";
export type SpendRulesEnvResolution = {
    kind: "off";
} | {
    kind: "invalid";
} | {
    kind: "explicit";
    path: string;
} | {
    kind: "default_optional";
    path: string;
} | {
    kind: "default_required";
    path: string;
};
export type SpendLedgerSetup = {
    ledger: SpendLedger | undefined;
    rulesActive: boolean;
    spendDirOffBlocksPay: boolean;
    sdkTooOldForRules: boolean;
    spendRulesEnvInvalid: boolean;
    spendDirEnvInvalid: boolean;
    rulesSeenBlocksPay: boolean;
    spendLedgerPeekUnreadable: boolean;
    /** Pay once and name spend_ledger_unreadable when peeking the default ledger under DIR=off. */
    spendLedgerPeekPayUnreadableNotice: boolean;
};
export declare function spendDirEnvMisconfigured(env: Record<string, string | undefined>): boolean;
export declare function spendRulesEnvMisconfigured(env: Record<string, string | undefined>): boolean;
export declare function formatSpendEnvMisconfigNotices(env: Record<string, string | undefined>): string[];
export declare function resolveSpendDirectory(env: Record<string, string | undefined>): string | null;
export declare function resolveSpendRulesEnv(env: Record<string, string | undefined>): SpendRulesEnvResolution;
export declare function resolveSpendRulesConfig(env: Record<string, string | undefined>, recordOnly: boolean): {
    rulesPath: string | null;
    rulesEnforced: boolean;
    rulesActive: boolean;
};
export declare function resetSpendLedgerEnvForTests(): void;
/**
 * The ledger to read for a refusal that happens because no ledger is in use: the configured folder, else the default one.
 * It is only read. A folder without a ledger holds no payments.
 */
export declare function spendLedgerForLookup(env: Record<string, string | undefined>): Promise<SpendLedger | undefined>;
export declare function spendLedgerSetupFromEnv(env: Record<string, string | undefined>, recordOnly: boolean): Promise<SpendLedgerSetup>;
/** Taken when a tool call starts, so a payment that finishes while the wallet is read counts as the same purchase. */
export declare function paymentCallStart(setup: SpendLedgerSetup): Promise<{
    callStart?: SpendLedgerCallStart;
}>;
export declare function getSpendLedgerSetup(env: Record<string, string | undefined>): Promise<SpendLedgerSetup>;
