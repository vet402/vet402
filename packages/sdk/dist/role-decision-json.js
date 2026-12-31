const MAX_DEPTH = 64;
const MAX_SAFE = 9007199254740991n;
function isJsonWs(c) {
    return c === " " || c === "\t" || c === "\n" || c === "\r";
}
function skipJsonWs(text, i) {
    while (i < text.length && isJsonWs(text[i]))
        i += 1;
    return i;
}
export function decodeJsonString(text, start) {
    if (text[start] !== '"')
        return null;
    let i = start + 1;
    let out = "";
    while (i < text.length) {
        const c = text[i];
        if (c === '"')
            return { end: i + 1, value: out };
        if (c === "\\") {
            const e = text[i + 1];
            if (e === "u") {
                const hex = text.slice(i + 2, i + 6);
                if (!/^[0-9a-fA-F]{4}$/.test(hex))
                    return null;
                out += String.fromCharCode(Number.parseInt(hex, 16));
                i += 6;
                continue;
            }
            const simple = {
                '"': '"',
                "\\": "\\",
                "/": "/",
                b: "\b",
                f: "\f",
                n: "\n",
                r: "\r",
                t: "\t",
            };
            if (e === undefined || simple[e] === undefined)
                return null;
            out += simple[e];
            i += 2;
            continue;
        }
        if (c < "\u0020")
            return null;
        out += c;
        i += 1;
    }
    return null;
}
function parseNumberRaw(text, start) {
    let i = start;
    if (text[i] === "-")
        i += 1;
    if (i >= text.length)
        return null;
    if (text[i] === "0") {
        i += 1;
    }
    else if (text[i] >= "1" && text[i] <= "9") {
        i += 1;
        while (i < text.length && text[i] >= "0" && text[i] <= "9")
            i += 1;
    }
    else {
        return null;
    }
    if (text[i] === ".") {
        i += 1;
        if (i >= text.length || text[i] < "0" || text[i] > "9")
            return null;
        while (i < text.length && text[i] >= "0" && text[i] <= "9")
            i += 1;
    }
    if (text[i] === "e" || text[i] === "E") {
        i += 1;
        if (text[i] === "+" || text[i] === "-")
            i += 1;
        if (i >= text.length || text[i] < "0" || text[i] > "9")
            return null;
        while (i < text.length && text[i] >= "0" && text[i] <= "9")
            i += 1;
    }
    return { end: i, raw: text.slice(start, i) };
}
function parseValue(text, i, depth) {
    if (depth > MAX_DEPTH)
        return "depth_exceeded";
    i = skipJsonWs(text, i);
    if (i >= text.length)
        return "invalid";
    const c = text[i];
    if (c === '"') {
        const s = decodeJsonString(text, i);
        if (s === null)
            return "invalid";
        return { end: s.end, value: { kind: "string", value: s.value } };
    }
    if (c === "{")
        return parseObject(text, i, depth);
    if (c === "[")
        return parseArray(text, i, depth);
    if (c === "t" && text.startsWith("true", i))
        return { end: i + 4, value: { kind: "boolean", value: true } };
    if (c === "f" && text.startsWith("false", i))
        return { end: i + 5, value: { kind: "boolean", value: false } };
    if (c === "n" && text.startsWith("null", i))
        return { end: i + 4, value: { kind: "null" } };
    if (c === "-" || (c >= "0" && c <= "9")) {
        const n = parseNumberRaw(text, i);
        if (n === null)
            return "invalid";
        return { end: n.end, value: { kind: "number", raw: n.raw } };
    }
    return "invalid";
}
function parseObject(text, start, depth) {
    if (depth > MAX_DEPTH)
        return "depth_exceeded";
    let i = start + 1;
    i = skipJsonWs(text, i);
    const entries = new Map();
    if (text[i] === "}")
        return { end: i + 1, value: { kind: "object", entries } };
    while (i < text.length) {
        const keyRes = decodeJsonString(text, i);
        if (keyRes === null)
            return "invalid";
        const key = keyRes.value;
        if (entries.has(key))
            return "duplicate_key";
        i = skipJsonWs(text, keyRes.end);
        if (text[i] !== ":")
            return "invalid";
        const valRes = parseValue(text, i + 1, depth + 1);
        if (valRes === "duplicate_key" || valRes === "invalid" || valRes === "depth_exceeded")
            return valRes;
        entries.set(key, valRes.value);
        i = skipJsonWs(text, valRes.end);
        if (text[i] === "}")
            return { end: i + 1, value: { kind: "object", entries } };
        if (text[i] !== ",")
            return "invalid";
        i = skipJsonWs(text, i + 1);
    }
    return "invalid";
}
function parseArray(text, start, depth) {
    if (depth > MAX_DEPTH)
        return "depth_exceeded";
    let i = start + 1;
    i = skipJsonWs(text, i);
    const items = [];
    if (text[i] === "]")
        return { end: i + 1, value: { kind: "array", items } };
    while (i < text.length) {
        const valRes = parseValue(text, i, depth + 1);
        if (valRes === "duplicate_key" || valRes === "invalid" || valRes === "depth_exceeded")
            return valRes;
        items.push(valRes.value);
        i = skipJsonWs(text, valRes.end);
        if (text[i] === "]")
            return { end: i + 1, value: { kind: "array", items } };
        if (text[i] !== ",")
            return "invalid";
        i = skipJsonWs(text, i + 1);
    }
    return "invalid";
}
export function parseRoleDecisionJson(text) {
    if (text.charCodeAt(0) === 0xfeff)
        return { ok: false, error: "invalid" };
    const start = skipJsonWs(text, 0);
    if (start >= text.length)
        return { ok: false, error: "invalid" };
    const parsed = parseValue(text, start, 0);
    if (parsed === "duplicate_key")
        return { ok: false, error: "duplicate_key" };
    if (parsed === "depth_exceeded")
        return { ok: false, error: "depth_exceeded" };
    if (parsed === "invalid")
        return { ok: false, error: "invalid" };
    const after = skipJsonWs(text, parsed.end);
    if (after !== text.length)
        return { ok: false, error: "invalid" };
    return { ok: true, value: parsed.value };
}
export function roleDecisionJsonToJs(value) {
    switch (value.kind) {
        case "null":
            return null;
        case "boolean":
            return value.value;
        case "string":
            return value.value;
        case "number": {
            const raw = value.raw;
            if (/^-?(0|[1-9][0-9]*)$/.test(raw)) {
                try {
                    const bi = BigInt(raw);
                    if (bi <= MAX_SAFE && bi >= -MAX_SAFE)
                        return Number(bi);
                }
                catch {
                    /* fall through */
                }
            }
            return raw;
        }
        case "array":
            return value.items.map((v) => roleDecisionJsonToJs(v));
        case "object": {
            const o = Object.create(null);
            for (const [k, v] of value.entries) {
                Object.defineProperty(o, k, {
                    value: roleDecisionJsonToJs(v),
                    enumerable: true,
                    writable: true,
                    configurable: true,
                });
            }
            return o;
        }
    }
}
export function jsonNumberLiteralUnsafe(literal) {
    const t = literal.trim();
    if (t.startsWith('"'))
        return false;
    if (t.includes(".") || /[eE]/.test(t))
        return true;
    if (!/^-?(0|[1-9][0-9]*)$/.test(t))
        return true;
    try {
        const n = BigInt(t);
        return n > MAX_SAFE || n < -MAX_SAFE;
    }
    catch {
        return true;
    }
}
function decodePointerToken(token) {
    return token.replace(/~1/g, "/").replace(/~0/g, "~");
}
function arrayIndex(part) {
    if (!/^(0|[1-9][0-9]*)$/.test(part))
        return null;
    const bi = BigInt(part);
    if (bi > MAX_SAFE)
        return null;
    return Number(bi);
}
function valueAt(root, pointer) {
    if (!pointer.startsWith("/"))
        return { ok: false };
    if (pointer === "/")
        return { ok: true, value: root };
    const parts = pointer.slice(1).split("/").map((t) => decodePointerToken(t));
    let cur = root;
    for (const part of parts) {
        if (cur.kind === "array") {
            const idx = arrayIndex(part);
            if (idx === null || idx >= cur.items.length)
                return { ok: false };
            cur = cur.items[idx];
        }
        else if (cur.kind === "object") {
            const child = cur.entries.get(part);
            if (child === undefined)
                return { ok: false };
            cur = child;
        }
        else {
            return { ok: false };
        }
    }
    return { ok: true, value: cur };
}
function isPlainObject(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}
export function resolveJsonPointer(doc, pointer) {
    if (!pointer.startsWith("/"))
        return { ok: false };
    if (pointer === "/")
        return { ok: true, value: doc };
    const parts = pointer
        .slice(1)
        .split("/")
        .map((t) => decodePointerToken(t));
    let cur = doc;
    for (const part of parts) {
        if (Array.isArray(cur)) {
            if (part === "-")
                return { ok: false };
            const idx = arrayIndex(part);
            if (idx === null || idx >= cur.length)
                return { ok: false };
            cur = cur[idx];
        }
        else if (isPlainObject(cur)) {
            if (!Object.prototype.hasOwnProperty.call(cur, part))
                return { ok: false };
            cur = cur[part];
        }
        else {
            return { ok: false };
        }
    }
    return { ok: true, value: cur };
}
export function pointerValueUnsafeInSource(root, pointer) {
    const found = valueAt(root, pointer);
    if (!found.ok)
        return false;
    if (found.value.kind !== "number")
        return false;
    return jsonNumberLiteralUnsafe(found.value.raw);
}
/** @internal */
export function __testOnlyJsonValuesEqual(a, b) {
    return JSON.stringify(canonicalize(a)) === JSON.stringify(canonicalize(b));
}
function canonicalize(v) {
    if (v === null || typeof v !== "object")
        return v;
    if (Array.isArray(v))
        return v.map(canonicalize);
    if (v instanceof Map) {
        const keys = [...v.keys()].sort();
        const o = Object.create(null);
        for (const k of keys) {
            Object.defineProperty(o, k, {
                value: canonicalize(v.get(k)),
                enumerable: true,
                writable: true,
                configurable: true,
            });
        }
        return o;
    }
    const keys = Object.keys(v).sort();
    const o = Object.create(null);
    for (const k of keys) {
        Object.defineProperty(o, k, {
            value: canonicalize(v[k]),
            enumerable: true,
            writable: true,
            configurable: true,
        });
    }
    return o;
}
/** @internal */
export function __testOnlyTreeToComparable(tree) {
    switch (tree.kind) {
        case "null":
            return null;
        case "boolean":
            return tree.value;
        case "string":
            return tree.value;
        case "number":
            return roleDecisionJsonToJs(tree);
        case "array":
            return tree.items.map((i) => __testOnlyTreeToComparable(i));
        case "object": {
            const o = Object.create(null);
            const keys = [...tree.entries.keys()].sort();
            for (const k of keys) {
                Object.defineProperty(o, k, {
                    value: __testOnlyTreeToComparable(tree.entries.get(k)),
                    enumerable: true,
                    writable: true,
                    configurable: true,
                });
            }
            return o;
        }
    }
}
