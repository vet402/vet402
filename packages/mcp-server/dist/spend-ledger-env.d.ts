import type { SpendLedger } from "@vet402/sdk";
/** Directory for `ledger-v1.json`, or `off` for no ledger. */
export declare const SPEND_DIR_ENV = "VET402_SPEND_DIR";
/** Path to spend-rules JSON, `off` to ignore rules, or unset for `~/.vet402/spend-rules.json` when present. */
export declare const SPEND_RULES_ENV = "VET402_SPEND_RULES";
export type SpendLedgerSetup = {
    ledger: SpendLedger | undefined;
    /** Owner spend-rules file is in effect. */
    rulesActive: boolean;
    /** Rules are on but spend dir is `off` — do not sign. */
    spendDirOffBlocksPay: boolean;
    /** Rules need {@link createFileSpendLedger} from a newer SDK. */
    sdkTooOldForRules: boolean;
};
export declare function resolveSpendDirectory(env: Record<string, string | undefined>): string | null;
/** When `recordOnly` is true, rules files are not read (PR 3 recording-only). */
export declare function resolveSpendRulesConfig(env: Record<string, string | undefined>, recordOnly: boolean): {
    rulesPath: string | null;
    rulesEnforced: boolean;
    rulesActive: boolean;
};
export declare function resetSpendLedgerEnvForTests(): void;
/**
 * `recordOnly` skips spend-rules (ledger records totals and pending rows only).
 * Set false in PR 4 to enforce the owner's rules file.
 */
export declare function spendLedgerSetupFromEnv(env: Record<string, string | undefined>, recordOnly: boolean): Promise<SpendLedgerSetup>;
/** Tests call this to exercise record-only mode. Production enforces owner rules files. */
export declare function setSpendRulesEnforcementForProcess(enabled: boolean): void;
export declare function getSpendLedgerSetup(env: Record<string, string | undefined>): Promise<SpendLedgerSetup>;
