/**
 * RFC 8785 JSON Canonicalization Scheme (minimal, for role-decision hashing only).
 */
export class RoleDecisionJcsError extends Error {
    constructor(message) {
        super(message);
        this.name = "RoleDecisionJcsError";
    }
}
function compareUtf16CodeUnits(a, b) {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i += 1) {
        const ca = a.charCodeAt(i);
        const cb = b.charCodeAt(i);
        if (ca !== cb)
            return ca - cb;
    }
    return a.length - b.length;
}
function serializeNumber(value) {
    if (Number.isNaN(value) || value === Infinity || value === -Infinity) {
        throw new RoleDecisionJcsError("non_finite_number");
    }
    return JSON.stringify(value);
}
function hasLoneSurrogate(s) {
    for (let i = 0; i < s.length; i += 1) {
        const c = s.charCodeAt(i);
        if (c >= 0xd800 && c <= 0xdbff) {
            if (i + 1 >= s.length)
                return true;
            const next = s.charCodeAt(i + 1);
            if (next < 0xdc00 || next > 0xdfff)
                return true;
            i += 1;
        }
        else if (c >= 0xdc00 && c <= 0xdfff) {
            return true;
        }
    }
    return false;
}
function serialize(value) {
    if (value === undefined) {
        throw new RoleDecisionJcsError("top_level_undefined");
    }
    if (value === null)
        return "null";
    if (typeof value === "boolean")
        return value ? "true" : "false";
    if (typeof value === "number")
        return serializeNumber(value);
    if (typeof value === "string") {
        if (hasLoneSurrogate(value)) {
            throw new RoleDecisionJcsError("lone_surrogate");
        }
        return JSON.stringify(value);
    }
    if (typeof value === "bigint" || typeof value === "function" || typeof value === "symbol") {
        throw new RoleDecisionJcsError("unsupported_type");
    }
    if (Array.isArray(value)) {
        return "[" + value.map((entry) => (entry === undefined ? "null" : serialize(entry))).join(",") + "]";
    }
    const obj = value;
    const keys = Object.keys(obj).filter((k) => obj[k] !== undefined);
    keys.sort(compareUtf16CodeUnits);
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + serialize(obj[k])).join(",") + "}";
}
export function roleDecisionJcsSerialize(value) {
    return serialize(value);
}
