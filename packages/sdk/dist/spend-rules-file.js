/**
 * Load spend rules from a owner-only JSON file. Stricter than {@link evaluateSpendRules}:
 * unknown fields refuse, and `maxPerDayUsd` is required.
 */
import { isAllowHostEntryValid } from "./spend-rules.js";
export const SPEND_RULES_FILE_VERSION = 1;
const TOP_KEYS = new Set(["version", "rules"]);
const RULE_KEYS = new Set([
    "maxPerTxUsd",
    "maxPerDayUsd",
    "maxCountPerHour",
    "perPayee",
    "perHost",
    "perResourceId",
    "denyPayTo",
    "allowHosts",
    "requireAllow",
    "minDeliveryRate",
    "expiresAt",
]);
const CAP_KEYS = new Set(["maxPerDayUsd", "maxCountPerHour"]);
function isPlainObject(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function capNumber(value) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
        return null;
    return value;
}
function parseCapsMap(raw, rejectCaseOnlyDuplicates) {
    if (!isPlainObject(raw))
        return null;
    const out = {};
    const keys = Object.keys(raw);
    if (rejectCaseOnlyDuplicates) {
        const lowered = keys.map((k) => k.toLowerCase());
        if (new Set(lowered).size !== lowered.length)
            return null;
    }
    for (const [key, row] of Object.entries(raw)) {
        if (typeof key !== "string" || !isPlainObject(row))
            return null;
        for (const inner of Object.keys(row)) {
            if (!CAP_KEYS.has(inner))
                return null;
        }
        const day = row.maxPerDayUsd === undefined ? undefined : capNumber(row.maxPerDayUsd);
        const hour = row.maxCountPerHour === undefined ? undefined : capNumber(row.maxCountPerHour);
        if (row.maxPerDayUsd !== undefined && day === null)
            return null;
        if (row.maxCountPerHour !== undefined && hour === null)
            return null;
        const caps = {};
        if (day !== undefined && day !== null)
            caps.maxPerDayUsd = day;
        if (hour !== undefined && hour !== null)
            caps.maxCountPerHour = hour;
        out[key] = caps;
    }
    return out;
}
/** Parse and validate file bytes. Does not touch the filesystem. */
export function parseSpendRulesFileJson(parsed) {
    if (!isPlainObject(parsed))
        return null;
    for (const key of Object.keys(parsed)) {
        if (!TOP_KEYS.has(key))
            return null;
    }
    if (parsed.version !== SPEND_RULES_FILE_VERSION)
        return null;
    if (!isPlainObject(parsed.rules))
        return null;
    const rules = parsed.rules;
    for (const key of Object.keys(rules)) {
        if (!RULE_KEYS.has(key))
            return null;
    }
    if (!("maxPerDayUsd" in rules))
        return null;
    const maxPerDayUsd = capNumber(rules.maxPerDayUsd);
    if (maxPerDayUsd === null)
        return null;
    const maxPerTxUsd = rules.maxPerTxUsd === undefined ? undefined : capNumber(rules.maxPerTxUsd);
    const maxCountPerHour = rules.maxCountPerHour === undefined ? undefined : capNumber(rules.maxCountPerHour);
    const minDeliveryRate = rules.minDeliveryRate === undefined ? undefined : capNumber(rules.minDeliveryRate);
    if (rules.maxPerTxUsd !== undefined && maxPerTxUsd === null)
        return null;
    if (rules.maxCountPerHour !== undefined && maxCountPerHour === null)
        return null;
    if (rules.minDeliveryRate !== undefined) {
        if (minDeliveryRate === undefined || minDeliveryRate === null || minDeliveryRate > 1)
            return null;
    }
    if (rules.requireAllow !== undefined && typeof rules.requireAllow !== "boolean")
        return null;
    if (rules.expiresAt !== undefined) {
        if (typeof rules.expiresAt !== "string" || Number.isNaN(Date.parse(rules.expiresAt)))
            return null;
    }
    if (rules.denyPayTo !== undefined) {
        if (!Array.isArray(rules.denyPayTo) || rules.denyPayTo.some((v) => typeof v !== "string"))
            return null;
    }
    let allowHosts;
    if (rules.allowHosts !== undefined) {
        if (!Array.isArray(rules.allowHosts) || rules.allowHosts.some((v) => typeof v !== "string"))
            return null;
        if (rules.allowHosts.some((v) => !isAllowHostEntryValid(v)))
            return null;
        allowHosts = rules.allowHosts.map((v) => v.trim());
    }
    let perPayee;
    if (rules.perPayee !== undefined) {
        const parsedPayee = parseCapsMap(rules.perPayee, true);
        if (parsedPayee === null)
            return null;
        perPayee = parsedPayee;
    }
    let perHost;
    if (rules.perHost !== undefined) {
        const parsedHost = parseCapsMap(rules.perHost, true);
        if (parsedHost === null)
            return null;
        perHost = parsedHost;
    }
    let perResourceId;
    if (rules.perResourceId !== undefined) {
        const parsedRes = parseCapsMap(rules.perResourceId, false);
        if (parsedRes === null)
            return null;
        perResourceId = parsedRes;
    }
    const out = { maxPerDayUsd };
    if (maxPerTxUsd !== undefined && maxPerTxUsd !== null)
        out.maxPerTxUsd = maxPerTxUsd;
    if (maxCountPerHour !== undefined && maxCountPerHour !== null)
        out.maxCountPerHour = maxCountPerHour;
    if (minDeliveryRate !== undefined && minDeliveryRate !== null)
        out.minDeliveryRate = minDeliveryRate;
    return {
        ...out,
        ...(rules.requireAllow === true ? { requireAllow: true } : {}),
        ...(rules.expiresAt !== undefined ? { expiresAt: rules.expiresAt } : {}),
        ...(rules.denyPayTo !== undefined ? { denyPayTo: [...rules.denyPayTo] } : {}),
        ...(allowHosts !== undefined ? { allowHosts } : {}),
        ...(perPayee !== undefined ? { perPayee } : {}),
        ...(perHost !== undefined ? { perHost } : {}),
        ...(perResourceId !== undefined ? { perResourceId } : {}),
    };
}
/** Returns false when group or others may write, or the owner is neither the process user nor root. */
export function spendRulesFilePermissionsOk(stat, processUid) {
    if (!stat.isFile)
        return false;
    if ((stat.mode & 0o022) !== 0)
        return false;
    return stat.uid === processUid || stat.uid === 0;
}
function parentDirPermissionsOk(mode) {
    return (mode & 0o022) === 0;
}
export async function loadSpendRulesFile(path) {
    const fs = await import("node:fs/promises");
    const { realpath, open } = await import("node:fs/promises");
    const { constants } = await import("node:fs");
    const { dirname } = await import("node:path");
    let text;
    try {
        const target = await realpath(path);
        const parentPath = await realpath(dirname(target));
        const parentStat = await fs.stat(parentPath);
        if (!parentDirPermissionsOk(parentStat.mode)) {
            return { ok: false, code: "spend_rules_invalid" };
        }
        const preStat = await fs.lstat(target);
        if (!preStat.isFile()) {
            return { ok: false, code: "spend_rules_invalid" };
        }
        const handle = await open(target, constants.O_RDONLY | constants.O_NONBLOCK);
        try {
            const stat = await handle.stat();
            if (!stat.isFile()) {
                return { ok: false, code: "spend_rules_invalid" };
            }
            if (!spendRulesFilePermissionsOk({ mode: stat.mode, uid: stat.uid, isFile: stat.isFile() }, process.getuid?.() ?? stat.uid)) {
                return { ok: false, code: "spend_rules_invalid" };
            }
            text = await handle.readFile("utf8");
        }
        finally {
            await handle.close();
        }
    }
    catch (error) {
        if (error?.code === "ENOENT")
            return { ok: false, code: "spend_rules_missing" };
        return { ok: false, code: "spend_rules_unreadable" };
    }
    let parsed;
    try {
        parsed = JSON.parse(text);
    }
    catch {
        return { ok: false, code: "spend_rules_unreadable" };
    }
    const rules = parseSpendRulesFileJson(parsed);
    if (rules === null)
        return { ok: false, code: "spend_rules_invalid" };
    return { ok: true, rules };
}
