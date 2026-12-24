/**
 * One shared spend ledger per MCP process for {@link pay_if_trusted} and {@link safe_pay}.
 * Paths default under `~/.vet402/`. The owner changes files and env; tools never expose write knobs.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";
export const SPEND_DIR_ENV = "VET402_SPEND_DIR";
export const SPEND_RULES_ENV = "VET402_SPEND_RULES";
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
export function resolveSpendRulesEnv(env) {
    const raw = env[SPEND_RULES_ENV]?.trim() ?? "";
    if (envIsExplicitOff(raw))
        return { kind: "off" };
    if (raw !== "" && envLooksLikeFalseOff(raw))
        return { kind: "invalid" };
    const defaultPath = join(vet402Root(env), "spend-rules.json");
    if (raw !== "")
        return { kind: "explicit", path: raw };
    if (existsSync(defaultPath))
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
/** Same shape checks as SDK `parseSpendLedgerFile` (peek only, no per-row import). */
function peekLedgerFileShape(parsed) {
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
        return null;
    const ledger = parsed;
    if (ledger.version !== 1)
        return null;
    if (typeof ledger.rulesSeen !== "boolean")
        return null;
    if (!Array.isArray(ledger.rows))
        return null;
    return { rulesSeen: ledger.rulesSeen };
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
        ...extra,
    };
}
async function peekRulesSeenInDefaultLedger(env) {
    const defaultDir = join(vet402Root(env), "spend");
    const ledgerPath = join(defaultDir, "ledger-v1.json");
    try {
        const { readFile } = await import("node:fs/promises");
        const raw = await readFile(ledgerPath, "utf8");
        const parsed = peekLedgerFileShape(JSON.parse(raw));
        if (parsed === null)
            return "unreadable";
        return parsed.rulesSeen === true;
    }
    catch (error) {
        const code = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
            ? error.code
            : undefined;
        if (code === "ENOENT")
            return "absent";
        return "unreadable";
    }
}
async function openLedger(dir, rulesPath, rulesEnforced) {
    const cached = ledgerByKey.get(dir);
    if (cached !== undefined)
        return cached;
    const inflight = ledgerOpenByKey.get(dir);
    if (inflight !== undefined)
        return inflight;
    const opening = (async () => {
        try {
            const { createFileSpendLedger } = await import("@vet402/sdk");
            const ledger = createFileSpendLedger({ dir, rulesPath: rulesPath ?? undefined, rulesEnforced });
            ledgerByKey.set(dir, ledger);
            return ledger;
        }
        finally {
            ledgerOpenByKey.delete(dir);
        }
    })();
    ledgerOpenByKey.set(dir, opening);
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
        const peek = await peekRulesSeenInDefaultLedger(env);
        if (peek === "unreadable") {
            return emptySetup({ spendLedgerPeekUnreadable: true });
        }
        if (peek === true) {
            return emptySetup({ rulesSeenBlocksPay: true });
        }
        return emptySetup({ rulesActive: rules.rulesActive });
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
    };
}
export async function getSpendLedgerSetup(env) {
    return spendLedgerSetupFromEnv(env, false);
}
