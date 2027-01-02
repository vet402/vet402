import { normalizeFindBuySource } from "../find-buy-job.js";
import { jcsSha256Hex } from "../role-decision.js";
import { kindNamed } from "./kind.js";
const ROLE_RE = /^[a-z0-9-]{1,32}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const MS_PER_HOUR = 3_600_000;
const MS_72H = 72 * MS_PER_HOUR;
const MIN_PICKS = 1;
const MAX_PICKS = 8;
const FORECAST_KEYS = new Set([
    "v",
    "role",
    "question",
    "picks",
    "rule",
    "answer_source",
    "made_at_ms",
]);
const QUESTION_KEYS = new Set(["kind", "station", "start_ms", "end_ms"]);
const PICK_KEYS = new Set(["shop", "value_dc", "period_start_ms", "period_end_ms", "receipt_sha256"]);
function compareUtf16(a, b) {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i += 1) {
        const d = a.charCodeAt(i) - b.charCodeAt(i);
        if (d !== 0)
            return d;
    }
    return a.length - b.length;
}
function unknownKeys(obj, allowed) {
    return Object.keys(obj).filter((k) => !allowed.has(k));
}
export function isObject(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}
export function isValidSafeInt(n, min, max) {
    if (typeof n !== "number")
        return false;
    if (!Number.isInteger(n) || Object.is(n, -0))
        return false;
    if (Math.abs(n) > Number.MAX_SAFE_INTEGER)
        return false;
    if (min !== undefined && n < min)
        return false;
    if (max !== undefined && n > max)
        return false;
    return true;
}
function isOnTheHour(ms) {
    return isValidSafeInt(ms) && ms % MS_PER_HOUR === 0;
}
function windowHours(start_ms, end_ms) {
    if (!isValidSafeInt(start_ms) || !isValidSafeInt(end_ms))
        return null;
    if (start_ms % MS_PER_HOUR !== 0 || end_ms % MS_PER_HOUR !== 0)
        return null;
    const span = end_ms - start_ms;
    if (span <= 0 || span % MS_PER_HOUR !== 0)
        return null;
    return span / MS_PER_HOUR;
}
function normalizeDc(n) {
    return Object.is(n, -0) ? 0 : n;
}
export function fahrenheitToDc(f) {
    if (!Number.isInteger(f) || Object.is(f, -0))
        return null;
    return normalizeDc(Math.round(((f - 32) * 50) / 9));
}
export function celsiusToDc(c) {
    if (!Number.isFinite(c))
        return null;
    return normalizeDc(Math.round(c * 10));
}
export function forecastSha256(f) {
    return jcsSha256Hex(f);
}
export function parseForecast(raw) {
    const problems = [];
    const push = (code) => {
        if (!problems.includes(code))
            problems.push(code);
    };
    if (!isObject(raw)) {
        return { ok: false, problems: ["forecast_not_object"] };
    }
    for (const k of unknownKeys(raw, FORECAST_KEYS))
        push(`unknown_field:${k}`);
    if (raw.v !== 1)
        push("v_invalid");
    if (typeof raw.role !== "string" || !ROLE_RE.test(raw.role))
        push("role_invalid");
    const named = isObject(raw.question) ? kindNamed(raw.question.kind) : null;
    // The rest is read as weather when the kind is not known, so every problem is still listed.
    const kind = named ?? kindNamed("temp_max");
    if (!isObject(raw.question)) {
        push("question_invalid");
    }
    else {
        for (const k of unknownKeys(raw.question, QUESTION_KEYS))
            push(`unknown_field:question.${k}`);
        if (named === null)
            push("question_kind_invalid");
        if (typeof raw.question.station !== "string" || !kind.subject.test(raw.question.station)) {
            push("station_invalid");
        }
        if (!isOnTheHour(raw.question.start_ms))
            push("start_ms_invalid");
        if (!isOnTheHour(raw.question.end_ms))
            push("end_ms_invalid");
        const hours = isObject(raw.question)
            ? windowHours(raw.question.start_ms, raw.question.end_ms)
            : null;
        if (hours === null)
            push("window_invalid");
        else if (hours < kind.hours[0] || hours > kind.hours[1])
            push("window_hours_invalid");
    }
    if (raw.rule !== "abs-error-1")
        push("rule_invalid");
    if (raw.answer_source !== kind.answer_source)
        push("answer_source_invalid");
    if (!isValidSafeInt(raw.made_at_ms))
        push("made_at_ms_invalid");
    if (isObject(raw.question) && isValidSafeInt(raw.made_at_ms)) {
        const start = raw.question.start_ms;
        if (raw.made_at_ms >= start)
            push("made_at_not_before_start");
        else if (start - raw.made_at_ms > MS_72H)
            push("made_at_too_early");
    }
    if (!Array.isArray(raw.picks)) {
        push("picks_invalid");
    }
    else if (raw.picks.length < MIN_PICKS || raw.picks.length > MAX_PICKS) {
        push("picks_count_invalid");
    }
    const question = isObject(raw.question) &&
        named !== null &&
        typeof raw.question.station === "string" &&
        isOnTheHour(raw.question.start_ms) &&
        isOnTheHour(raw.question.end_ms)
        ? {
            kind: kind.name,
            station: raw.question.station,
            start_ms: raw.question.start_ms,
            end_ms: raw.question.end_ms,
        }
        : null;
    const parsedPicks = [];
    if (Array.isArray(raw.picks)) {
        for (let i = 0; i < raw.picks.length; i += 1) {
            const p = raw.picks[i];
            if (!isObject(p)) {
                push("pick_invalid");
                continue;
            }
            for (const k of unknownKeys(p, PICK_KEYS))
                push(`unknown_field:picks[${i}].${k}`);
            let shopOk = false;
            if (typeof p.shop === "string") {
                try {
                    const norm = normalizeFindBuySource({ url: p.shop });
                    if (norm.kind === "url" && norm.value === p.shop)
                        shopOk = true;
                    else
                        push(`shop_not_normalized:picks[${i}]`);
                }
                catch {
                    push(`shop_invalid:picks[${i}]`);
                }
            }
            else
                push(`shop_invalid:picks[${i}]`);
            if (!isValidSafeInt(p.value_dc, ...kind.values))
                push(`value_dc_invalid:picks[${i}]`);
            if (!isValidSafeInt(p.period_start_ms))
                push(`period_start_invalid:picks[${i}]`);
            if (!isValidSafeInt(p.period_end_ms))
                push(`period_end_invalid:picks[${i}]`);
            if (question !== null && isValidSafeInt(p.period_start_ms) && isValidSafeInt(p.period_end_ms)) {
                if (p.period_start_ms !== question.start_ms || p.period_end_ms !== question.end_ms) {
                    push(`period_mismatch:picks[${i}]`);
                }
            }
            if (typeof p.receipt_sha256 !== "string" || !SHA256_RE.test(p.receipt_sha256)) {
                push(`receipt_sha256_invalid:picks[${i}]`);
            }
            if (shopOk && isValidSafeInt(p.value_dc, ...kind.values)) {
                parsedPicks.push({
                    shop: p.shop,
                    value_dc: p.value_dc,
                    period_start_ms: p.period_start_ms,
                    period_end_ms: p.period_end_ms,
                    receipt_sha256: p.receipt_sha256,
                });
            }
        }
        const shops = parsedPicks.map((x) => x.shop);
        const sorted = [...shops].sort(compareUtf16);
        for (let i = 1; i < sorted.length; i += 1) {
            if (sorted[i] === sorted[i - 1])
                push("shop_duplicate");
        }
        for (let i = 1; i < shops.length; i += 1) {
            if (compareUtf16(shops[i - 1], shops[i]) > 0)
                push("picks_order_invalid");
        }
    }
    if (problems.length > 0)
        return { ok: false, problems };
    const forecast = {
        v: 1,
        role: raw.role,
        question: question,
        picks: parsedPicks,
        rule: "abs-error-1",
        answer_source: kind.answer_source,
        made_at_ms: raw.made_at_ms,
    };
    return { ok: true, forecast };
}
export function proofOf(f, anchor) {
    if (anchor === null)
        return { ok: true, kind: "local_only" };
    if (!isObject(anchor) || !isObject(f) || !isObject(f.question))
        return { ok: false };
    if (typeof anchor.sha256 !== "string" || !SHA256_RE.test(anchor.sha256) || !isValidSafeInt(anchor.anchored_at_ms))
        return { ok: false };
    const expected = forecastSha256(f);
    if (anchor.sha256 !== expected)
        return { ok: false };
    if (anchor.anchored_at_ms < f.question.start_ms)
        return { ok: true, kind: "before_start" };
    return { ok: true, kind: "after_start" };
}
