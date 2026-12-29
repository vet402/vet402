/**
 * One shared spend ledger per MCP process for {@link pay_if_trusted} and {@link safe_pay}.
 * Paths default under `~/.vet402/`. The owner changes files and env; tools never expose write knobs.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { statSync } from "node:fs";
export const SPEND_DIR_ENV = "VET402_SPEND_DIR";
export const SPEND_RULES_ENV = "VET402_SPEND_RULES";
/** Tests only: override `~/.vet402` for default spend-rules and spend-dir paths. Not documented for operators. */
export const SPEND_TEST_HOME_ENV = "VET402_TEST_SPEND_RULES_HOME";
export const SPEND_ENV_MISCONFIG_NOTICE = "The spend rules configuration could not be read. The owner sets spending limits. This server did not sign.";
export const SPEND_DIR_ENV_MISCONFIG_NOTICE = "The spend ledger directory configuration could not be read. The owner sets spending limits. This server did not sign.";
const ledgerByKey = new Map();
const ledgerOpenByKey = new Map();
function vet402Root(env) {
    const testRoot = env[SPEND_TEST_HOME_ENV]?.trim() ?? "";
    if (testRoot !== "")
        return testRoot;
    return join(homedir(), ".vet402");
}
function envIsExplicitOff(raw) {
    return /^off$/i.test(raw);
}
function envLooksLikeFalseOff(raw) {
    return /^(0|false|none)$/i.test(raw);
}
export function spendDirEnvMisconfigured(env) {
    const raw = env[SPEND_DIR_ENV]?.trim() ?? "";
    return raw !== "" && !envIsExplicitOff(raw) && envLooksLikeFalseOff(raw);
}
export function spendRulesEnvMisconfigured(env) {
    const raw = env[SPEND_RULES_ENV]?.trim() ?? "";
    return raw !== "" && !envIsExplicitOff(raw) && envLooksLikeFalseOff(raw);
}
export function formatSpendEnvMisconfigNotices(env) {
    const out = [];
    if (spendDirEnvMisconfigured(env))
        out.push(SPEND_DIR_ENV_MISCONFIG_NOTICE);
    if (spendRulesEnvMisconfigured(env))
        out.push(SPEND_ENV_MISCONFIG_NOTICE);
    return out;
}
export function resolveSpendDirectory(env) {
    const raw = env[SPEND_DIR_ENV]?.trim() ?? "";
    if (envIsExplicitOff(raw))
        return null;
    if (raw !== "" && envLooksLikeFalseOff(raw))
        return null;
    return raw !== "" ? raw : join(vet402Root(env), "spend");
}
/** False only when the file is known to be absent. A folder that cannot be searched hides whether rules exist. */
function defaultRulesFileMayExist(path) {
    try {
        statSync(path);
        return true;
    }
    catch (error) {
        const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
        return code !== "ENOENT" && code !== "ENOTDIR";
    }
}
export function resolveSpendRulesEnv(env) {
    const raw = env[SPEND_RULES_ENV]?.trim() ?? "";
    if (envIsExplicitOff(raw))
        return { kind: "off" };
    if (raw !== "" && envLooksLikeFalseOff(raw))
        return { kind: "invalid" };
    const defaultPath = join(vet402Root(env), "spend-rules.json");
    if (raw !== "")
        return { kind: "explicit", path: raw };
    if (defaultRulesFileMayExist(defaultPath))
        return { kind: "default_required", path: defaultPath };
    return { kind: "default_optional", path: defaultPath };
}
export function resolveSpendRulesConfig(env, recordOnly) {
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
export function resetSpendLedgerEnvForTests() {
    ledgerByKey.clear();
    ledgerOpenByKey.clear();
}
function emptySetup(extra = {}) {
    return {
        ledger: undefined,
        rulesActive: false,
        spendDirOffBlocksPay: false,
        sdkTooOldForRules: false,
        spendRulesEnvInvalid: false,
        spendDirEnvInvalid: false,
        rulesSeenBlocksPay: false,
        spendLedgerPeekUnreadable: false,
        spendLedgerPeekPayUnreadableNotice: false,
        ...extra,
    };
}
/**
 * The ledger to read for a refusal that happens because no ledger is in use: the configured folder, else the default one.
 * It is only read. A folder without a ledger holds no payments.
 */
export async function spendLedgerForLookup(env) {
    const { createFileSpendLedger } = await import("@vet402/sdk");
    if (typeof createFileSpendLedger !== "function")
        return undefined;
    return createFileSpendLedger({ dir: resolveSpendDirectory(env) ?? join(vet402Root(env), "spend"), rulesPath: null });
}
async function peekDefaultLedgerWhenSpendDirOff(env) {
    const defaultDir = join(vet402Root(env), "spend");
    const ledgerPath = join(defaultDir, "ledger-v1.json");
    try {
        const { readFile } = await import("node:fs/promises");
        const { classifyLedgerPeekWhenRulesOptional } = await import("@vet402/sdk");
        const raw = await readFile(ledgerPath, "utf8");
        return classifyLedgerPeekWhenRulesOptional(raw);
    }
    catch (error) {
        const code = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
            ? error.code
            : undefined;
        if (code === "ENOENT")
            return "absent";
        if (code === "EACCES" || code === "EPERM" || code === "EISDIR")
            return "allow_with_notice";
        return "unreadable_refuse";
    }
}
async function openLedger(dir, rulesPath, rulesEnforced) {
    // Whether rules may exist can change while the process runs, so it is part of the key.
    // Past use of rules is read from the ledger file (`rulesSeen`), not remembered here.
    const key = JSON.stringify([dir, rulesPath, rulesEnforced]);
    const cached = ledgerByKey.get(key);
    if (cached !== undefined)
        return cached;
    const inflight = ledgerOpenByKey.get(key);
    if (inflight !== undefined)
        return inflight;
    const opening = (async () => {
        try {
            const { createFileSpendLedger } = await import("@vet402/sdk");
            const ledger = createFileSpendLedger({ dir, rulesPath: rulesPath ?? undefined, rulesEnforced });
            ledgerByKey.set(key, ledger);
            return ledger;
        }
        finally {
            ledgerOpenByKey.delete(key);
        }
    })();
    ledgerOpenByKey.set(key, opening);
    return opening;
}
export async function spendLedgerSetupFromEnv(env, recordOnly) {
    const rulesEnvInvalid = spendRulesEnvMisconfigured(env);
    const dirEnvInvalid = spendDirEnvMisconfigured(env);
    if (rulesEnvInvalid || dirEnvInvalid) {
        return emptySetup({
            spendRulesEnvInvalid: rulesEnvInvalid,
            spendDirEnvInvalid: dirEnvInvalid,
        });
    }
    const dir = resolveSpendDirectory(env);
    const rules = resolveSpendRulesConfig(env, recordOnly);
    const rulesEnv = resolveSpendRulesEnv(env);
    if (dir === null) {
        if (rulesEnv.kind === "off") {
            return emptySetup();
        }
        if (rules.rulesActive) {
            return emptySetup({ rulesActive: true, spendDirOffBlocksPay: true });
        }
        const peek = await peekDefaultLedgerWhenSpendDirOff(env);
        if (peek === "rules_missing") {
            return emptySetup({ rulesSeenBlocksPay: true });
        }
        if (peek === "unreadable_refuse") {
            return emptySetup({ spendLedgerPeekUnreadable: true });
        }
        if (peek === "allow_with_notice") {
            return emptySetup({ spendLedgerPeekPayUnreadableNotice: true });
        }
        return emptySetup();
    }
    const sdk = (await import("@vet402/sdk"));
    if (typeof sdk.createFileSpendLedger !== "function") {
        return emptySetup({
            rulesActive: rules.rulesActive,
            sdkTooOldForRules: rules.rulesActive,
        });
    }
    const ledger = await openLedger(dir, rules.rulesPath, rules.rulesEnforced);
    return {
        ledger,
        rulesActive: rules.rulesActive,
        spendDirOffBlocksPay: false,
        sdkTooOldForRules: false,
        spendRulesEnvInvalid: false,
        spendDirEnvInvalid: false,
        rulesSeenBlocksPay: false,
        spendLedgerPeekUnreadable: false,
        spendLedgerPeekPayUnreadableNotice: false,
    };
}
/** Taken when a tool call starts, so a payment that finishes while the wallet is read counts as the same purchase. */
export async function paymentCallStart(setup) {
    if (setup.ledger === undefined)
        return {};
    const { spendLedgerCallStart } = (await import("@vet402/sdk"));
    return spendLedgerCallStart === undefined ? {} : { callStart: await spendLedgerCallStart(setup.ledger) };
}
export async function getSpendLedgerSetup(env) {
    return spendLedgerSetupFromEnv(env, false);
}
