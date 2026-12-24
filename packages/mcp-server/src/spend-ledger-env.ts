/**
 * One shared spend ledger per MCP process for {@link pay_if_trusted} and {@link safe_pay}.
 * Paths default under `~/.vet402/`. The owner changes files and env; tools never expose write knobs.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";
import type { SpendLedger } from "@vet402/sdk";

/** Directory for `ledger-v1.json`, or `off` for no ledger. */
export const SPEND_DIR_ENV = "VET402_SPEND_DIR";
/** Path to spend-rules JSON, `off` to ignore rules, or unset for `~/.vet402/spend-rules.json` when present. */
export const SPEND_RULES_ENV = "VET402_SPEND_RULES";

export type SpendLedgerSetup = {
  ledger: SpendLedger | undefined;
  /** Owner spend-rules file is in effect. */
  rulesActive: boolean;
  /** Rules are on but spend dir is `off` — do not sign. */
  spendDirOffBlocksPay: boolean;
  /** Rules need {@link createFileSpendLedger} from a newer SDK. */
  sdkTooOldForRules: boolean;
};

const ledgerByKey = new Map<string, SpendLedger>();

function envIsOff(raw: string | undefined): boolean {
  return /^(off|0|false|none)$/i.test((raw ?? "").trim());
}

export function resolveSpendDirectory(env: Record<string, string | undefined>): string | null {
  const raw = env[SPEND_DIR_ENV]?.trim() ?? "";
  if (envIsOff(raw)) return null;
  return raw !== "" ? raw : join(homedir(), ".vet402", "spend");
}

/** When `recordOnly` is true, rules files are not read (PR 3 recording-only). */
export function resolveSpendRulesConfig(
  env: Record<string, string | undefined>,
  recordOnly: boolean,
): { rulesPath: string | null; rulesEnforced: boolean; rulesActive: boolean } {
  if (recordOnly) {
    return { rulesPath: null, rulesEnforced: false, rulesActive: false };
  }
  const raw = env[SPEND_RULES_ENV]?.trim() ?? "";
  if (envIsOff(raw)) {
    return { rulesPath: null, rulesEnforced: false, rulesActive: false };
  }
  if (raw !== "") {
    return { rulesPath: raw, rulesEnforced: true, rulesActive: true };
  }
  const defaultPath = join(homedir(), ".vet402", "spend-rules.json");
  if (existsSync(defaultPath)) {
    return { rulesPath: defaultPath, rulesEnforced: true, rulesActive: true };
  }
  return { rulesPath: null, rulesEnforced: false, rulesActive: false };
}

export function resetSpendLedgerEnvForTests(): void {
  ledgerByKey.clear();
}

async function openLedger(
  dir: string,
  rulesPath: string | null,
  rulesEnforced: boolean,
): Promise<SpendLedger> {
  const cacheKey = `${dir}\0${rulesPath ?? ""}\0${rulesEnforced ? "1" : "0"}`;
  const cached = ledgerByKey.get(cacheKey);
  if (cached !== undefined) return cached;
  const { createFileSpendLedger } = await import("@vet402/sdk");
  const ledger = createFileSpendLedger({ dir, rulesPath: rulesPath ?? undefined, rulesEnforced });
  ledgerByKey.set(cacheKey, ledger);
  return ledger;
}

/**
 * `recordOnly` skips spend-rules (ledger records totals and pending rows only).
 * Set false in PR 4 to enforce the owner's rules file.
 */
export async function spendLedgerSetupFromEnv(
  env: Record<string, string | undefined>,
  recordOnly: boolean,
): Promise<SpendLedgerSetup> {
  const dir = resolveSpendDirectory(env);
  const rules = resolveSpendRulesConfig(env, recordOnly);

  if (rules.rulesActive && dir === null) {
    return {
      ledger: undefined,
      rulesActive: true,
      spendDirOffBlocksPay: true,
      sdkTooOldForRules: false,
    };
  }
  if (dir === null) {
    return {
      ledger: undefined,
      rulesActive: rules.rulesActive,
      spendDirOffBlocksPay: false,
      sdkTooOldForRules: false,
    };
  }

  const sdk = (await import("@vet402/sdk")) as { createFileSpendLedger?: unknown };
  if (typeof sdk.createFileSpendLedger !== "function") {
    return {
      ledger: undefined,
      rulesActive: rules.rulesActive,
      spendDirOffBlocksPay: false,
      sdkTooOldForRules: rules.rulesActive,
    };
  }

  const ledger = await openLedger(dir, rules.rulesPath, rules.rulesEnforced);
  return {
    ledger,
    rulesActive: rules.rulesActive,
    spendDirOffBlocksPay: false,
    sdkTooOldForRules: false,
  };
}

let setupRecordOnly = false;

/** Tests call this to exercise record-only mode. Production enforces owner rules files. */
export function setSpendRulesEnforcementForProcess(enabled: boolean): void {
  setupRecordOnly = !enabled;
  resetSpendLedgerEnvForTests();
}

export async function getSpendLedgerSetup(env: Record<string, string | undefined>): Promise<SpendLedgerSetup> {
  return spendLedgerSetupFromEnv(env, setupRecordOnly);
}