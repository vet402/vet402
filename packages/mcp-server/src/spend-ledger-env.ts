/**
 * One shared spend ledger per MCP process for {@link pay_if_trusted} and {@link safe_pay}.
 * Paths default under `~/.vet402/`. The owner changes files and env; tools never expose write knobs.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";
import type { SpendLedger } from "@vet402/sdk";

export const SPEND_DIR_ENV = "VET402_SPEND_DIR";
export const SPEND_RULES_ENV = "VET402_SPEND_RULES";
export const SPEND_TEST_HOME_ENV = "VET402_TEST_SPEND_RULES_HOME";

export type SpendRulesEnvResolution =
  | { kind: "off" }
  | { kind: "invalid" }
  | { kind: "explicit"; path: string }
  | { kind: "default_optional"; path: string }
  | { kind: "default_required"; path: string };

export type SpendLedgerSetup = {
  ledger: SpendLedger | undefined;
  rulesActive: boolean;
  spendDirOffBlocksPay: boolean;
  sdkTooOldForRules: boolean;
  spendEnvMisconfigured: boolean;
};

const ledgerByKey = new Map<string, SpendLedger>();

function vet402Root(env: Record<string, string | undefined>): string {
  const testRoot = env[SPEND_TEST_HOME_ENV]?.trim() ?? "";
  if (testRoot !== "") return testRoot;
  return join(homedir(), ".vet402");
}

function envIsExplicitOff(raw: string): boolean {
  return /^off$/i.test(raw);
}

function envLooksLikeFalseOff(raw: string): boolean {
  return /^(0|false|none)$/i.test(raw);
}

export function spendDirEnvMisconfigured(env: Record<string, string | undefined>): boolean {
  const raw = env[SPEND_DIR_ENV]?.trim() ?? "";
  return raw !== "" && !envIsExplicitOff(raw) && envLooksLikeFalseOff(raw);
}

export function spendRulesEnvMisconfigured(env: Record<string, string | undefined>): boolean {
  const raw = env[SPEND_RULES_ENV]?.trim() ?? "";
  return raw !== "" && !envIsExplicitOff(raw) && envLooksLikeFalseOff(raw);
}

export function formatSpendEnvMisconfigNotices(env: Record<string, string | undefined>): string[] {
  const out: string[] = [];
  if (spendDirEnvMisconfigured(env)) {
    out.push(
      `${SPEND_DIR_ENV} must be the word off (any case) to disable the spend ledger. This server will not sign payments until it is fixed.`,
    );
  }
  if (spendRulesEnvMisconfigured(env)) {
    out.push(
      `${SPEND_RULES_ENV} must be the word off (any case) to disable spend rules. This server will not sign payments until it is fixed.`,
    );
  }
  return out;
}

export function resolveSpendDirectory(env: Record<string, string | undefined>): string | null {
  const raw = env[SPEND_DIR_ENV]?.trim() ?? "";
  if (envIsExplicitOff(raw)) return null;
  if (raw !== "" && envLooksLikeFalseOff(raw)) return null;
  return raw !== "" ? raw : join(vet402Root(env), "spend");
}

export function resolveSpendRulesEnv(env: Record<string, string | undefined>): SpendRulesEnvResolution {
  const raw = env[SPEND_RULES_ENV]?.trim() ?? "";
  if (envIsExplicitOff(raw)) return { kind: "off" };
  if (raw !== "" && envLooksLikeFalseOff(raw)) return { kind: "invalid" };
  const defaultPath = join(vet402Root(env), "spend-rules.json");
  if (raw !== "") return { kind: "explicit", path: raw };
  if (existsSync(defaultPath)) return { kind: "default_required", path: defaultPath };
  return { kind: "default_optional", path: defaultPath };
}

export function resolveSpendRulesConfig(
  env: Record<string, string | undefined>,
  recordOnly: boolean,
): { rulesPath: string | null; rulesEnforced: boolean; rulesActive: boolean } {
  if (recordOnly) {
    return { rulesPath: null, rulesEnforced: false, rulesActive: false };
  }
  const resolved = resolveSpendRulesEnv(env);
  if (resolved.kind === "off" || resolved.kind === "invalid") {
    return { rulesPath: null, rulesEnforced: false, rulesActive: false };
  }
  if (resolved.kind === "explicit" || resolved.kind === "default_required") {
    return { rulesPath: resolved.path, rulesEnforced: true, rulesActive: true };
  }
  return { rulesPath: resolved.path, rulesEnforced: false, rulesActive: false };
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

export async function spendLedgerSetupFromEnv(
  env: Record<string, string | undefined>,
  recordOnly: boolean,
): Promise<SpendLedgerSetup> {
  const spendEnvMisconfigured = spendDirEnvMisconfigured(env) || spendRulesEnvMisconfigured(env);
  if (spendEnvMisconfigured) {
    return {
      ledger: undefined,
      rulesActive: false,
      spendDirOffBlocksPay: false,
      sdkTooOldForRules: false,
      spendEnvMisconfigured: true,
    };
  }
  const dir = resolveSpendDirectory(env);
  const rules = resolveSpendRulesConfig(env, recordOnly);

  if (rules.rulesActive && dir === null) {
    return {
      ledger: undefined,
      rulesActive: true,
      spendDirOffBlocksPay: true,
      sdkTooOldForRules: false,
      spendEnvMisconfigured: false,
    };
  }
  if (dir === null) {
    return {
      ledger: undefined,
      rulesActive: rules.rulesActive,
      spendDirOffBlocksPay: false,
      sdkTooOldForRules: false,
      spendEnvMisconfigured: false,
    };
  }

  const sdk = (await import("@vet402/sdk")) as { createFileSpendLedger?: unknown };
  if (typeof sdk.createFileSpendLedger !== "function") {
    return {
      ledger: undefined,
      rulesActive: rules.rulesActive,
      spendDirOffBlocksPay: false,
      sdkTooOldForRules: rules.rulesActive,
      spendEnvMisconfigured: false,
    };
  }

  const ledger = await openLedger(dir, rules.rulesPath, rules.rulesEnforced);
  return {
    ledger,
    rulesActive: rules.rulesActive,
    spendDirOffBlocksPay: false,
    sdkTooOldForRules: false,
    spendEnvMisconfigured: false,
  };
}

export async function getSpendLedgerSetup(env: Record<string, string | undefined>): Promise<SpendLedgerSetup> {
  return spendLedgerSetupFromEnv(env, false);
}
