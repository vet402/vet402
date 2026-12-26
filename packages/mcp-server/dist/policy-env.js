import { DEFAULT_MAX_PER_TX_USD } from "./ceiling.js";
const SESSION_MAX_ENV = "VOUCH_SESSION_MAX_USD";
const WAIVE_ENV = "VOUCH_ALLOW_WAIVE_VET402";
const L1_FLOOR_ENV = "VOUCH_MIN_L1_DELIVERIES";
let sessionSpentMicros = 0n;
function usdAmountToMicros(amountUsd) {
    if (!Number.isFinite(amountUsd) || amountUsd <= 0)
        return null;
    const micros = amountUsd * 1_000_000;
    if (!Number.isFinite(micros) || micros > Number.MAX_SAFE_INTEGER)
        return null;
    // Nearest, not floor: 2.01 * 1_000_000 is 2009999.9999999998 as a double, and the cap would lose a micro.
    const m = Math.round(micros);
    if (m < 1)
        return null;
    return BigInt(m);
}
function capUsdToMicros(capUsd) {
    const cap = usdAmountToMicros(capUsd);
    if (cap === null)
        return 0n;
    return cap;
}
export function resetSessionSpendForTests() {
    sessionSpentMicros = 0n;
}
export function sessionCapUsd(rawEnv) {
    const trimmed = typeof rawEnv === "string" ? rawEnv.trim() : "";
    const parsed = trimmed === "" ? Number.NaN : Number(trimmed);
    if (!Number.isFinite(parsed) || parsed <= 0)
        return DEFAULT_MAX_PER_TX_USD * 10;
    return parsed;
}
export function policyFromEnv(env) {
    const waive = env[WAIVE_ENV]?.trim().toLowerCase() === "true";
    const l1 = Number(env[L1_FLOOR_ENV]);
    const evidence = waive && Number.isInteger(l1) && l1 >= 1 ? { minL1Deliveries: l1, source: "vet402" } : undefined;
    return {
        requireVet402Allow: !waive,
        ...(evidence ? { evidence } : {}),
    };
}
function maxFloor(a, b) {
    const vals = [a, b].filter((n) => typeof n === "number" && Number.isInteger(n) && n >= 0);
    if (vals.length === 0)
        return undefined;
    return Math.max(...vals);
}
/**
 * source は厳しい側へ合成する（11/22 証明の監査 whitehat-R5-1 / adversary-N4）。
 * 同じなら その値、違えば both（両方を読み、どちらかが読めなければ拒否）。
 * ツールが The Graph を求めて鍵が無い時は、SDK の graph_key_not_configured で拒否される。
 */
function strictestSource(envSource, toolSource) {
    const env = envSource ?? "vet402";
    if (toolSource === undefined || toolSource === env)
        return env;
    return "both";
}
function mergedEvidence(envEv, toolEv) {
    const minL1 = maxFloor(envEv?.minL1Deliveries, toolEv?.minL1Deliveries);
    const minSub = maxFloor(envEv?.minSubgraphReceipts, toolEv?.minSubgraphReceipts);
    const source = strictestSource(envEv?.source, toolEv?.source);
    if (minL1 === undefined && minSub === undefined && envEv === undefined && toolEv === undefined)
        return undefined;
    return {
        source,
        ...(minL1 !== undefined && minL1 > 0 ? { minL1Deliveries: minL1 } : {}),
        ...(minSub !== undefined && minSub > 0 ? { minSubgraphReceipts: minSub } : {}),
    };
}
/** Tool input may only tighten policy relative to env (never waive or lower floors). */
export function mergePolicyFromEnv(envPolicy, tool) {
    const envWaive = envPolicy.requireVet402Allow === false;
    let requireVet402Allow = true;
    if (tool?.requireVet402Allow === true) {
        requireVet402Allow = true;
    }
    else if (envWaive && tool?.requireVet402Allow === false) {
        requireVet402Allow = false;
    }
    else if (envWaive && tool?.requireVet402Allow === undefined) {
        requireVet402Allow = false;
    }
    const evidence = mergedEvidence(envPolicy.evidence, tool?.evidence);
    if (!requireVet402Allow) {
        const floors = [evidence?.minL1Deliveries, evidence?.minSubgraphReceipts].some((n) => typeof n === "number" && n >= 1);
        if (!floors)
            return { requireVet402Allow: true };
        return { requireVet402Allow: false, ...(evidence ? { evidence } : {}) };
    }
    return {
        requireVet402Allow: true,
        ...(evidence ? { evidence } : {}),
    };
}
/** @deprecated Use tryReserveSessionSpend — kept for tests that import chargeSessionSpend directly. */
export function sessionWouldExceed(amountUsd, cap) {
    const micros = usdAmountToMicros(amountUsd);
    if (micros === null)
        return false;
    return sessionSpentMicros + micros > capUsdToMicros(cap);
}
/** Reserve spend before an awaited payment; release with {@link releaseSessionSpend} if nothing was signed. */
export function tryReserveSessionSpend(amountUsd, cap) {
    const micros = usdAmountToMicros(amountUsd);
    if (micros === null)
        return true;
    return tryReserveSessionSpendMicros(micros, cap);
}
/** Same session bucket as {@link tryReserveSessionSpend}, in integer micros. */
export function tryReserveSessionSpendMicros(amountMicros, capUsd) {
    if (amountMicros <= 0n)
        return true;
    const capMicros = capUsdToMicros(capUsd);
    if (sessionSpentMicros + amountMicros > capMicros)
        return false;
    sessionSpentMicros += amountMicros;
    return true;
}
export function releaseSessionSpend(amountUsd) {
    const micros = usdAmountToMicros(amountUsd);
    if (micros === null)
        return;
    releaseSessionSpendMicros(micros);
}
export function releaseSessionSpendMicros(amountMicros) {
    if (amountMicros <= 0n)
        return;
    sessionSpentMicros = sessionSpentMicros > amountMicros ? sessionSpentMicros - amountMicros : 0n;
}
export function sessionSpentTotal() {
    return Number(sessionSpentMicros) / 1_000_000;
}
export function sessionSpentMicrosTotal() {
    return sessionSpentMicros;
}
export function chargeSessionSpend(amountUsd, cap) {
    return tryReserveSessionSpend(amountUsd, cap);
}
