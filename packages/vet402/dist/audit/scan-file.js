import { ruleMeta } from "./catalog.js";
const TESTNET_MARKERS = /eip155:84532|eip155:11155111|sepolia|base-sepolia|fuji|amoy|testnet|holesky|goerli|devnet|solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1|cardano:preprod|tvm:-3\b/i;
const BURN_PAYTO = /payTo\s*:\s*["'`]0x0{40}["'`]|payTo\s*=\s*["'`]0x0{40}["'`]/i;
function lineExcerpt(lines, line) {
    const raw = lines[line - 1] ?? "";
    const t = raw.trim();
    return t.length > 120 ? `${t.slice(0, 117)}...` : t;
}
function push(out, id, lines, line) {
    out.push({ id, line, excerpt: lineExcerpt(lines, line) });
}
function settleBeforeValidation(lines) {
    const out = [];
    const settleRe = /\b(settle|settlePayment)\s*\(/;
    const badStatusRe = /\b(status|sendStatus)\s*\(\s*(400|405|422)\b/;
    for (let i = 0; i < lines.length; i++) {
        if (!settleRe.test(lines[i]))
            continue;
        const settleLine = i + 1;
        for (let j = i + 1; j < Math.min(lines.length, i + 40); j++) {
            if (badStatusRe.test(lines[j])) {
                push(out, "settle_before_validation", lines, settleLine);
                break;
            }
        }
    }
    return out;
}
function eip712ExtraMissing(relativePath, content, lines) {
    const out = [];
    if (/\.(test|spec)\.[cm]?[jt]sx?$|\.test\.py$/i.test(relativePath))
        return out;
    if (!/eip155:/i.test(content) && !/network\s*:\s*["'`]eip155/i.test(content))
        return out;
    // Only a written list of terms. Types, reads such as accepts[0] and lists built elsewhere say nothing about extra.
    const acceptsIdx = content.search(/\baccepts["'`]?\s*[:=]\s*(?:\[\s*)?\{/);
    if (acceptsIdx === -1)
        return out;
    const window = content.slice(acceptsIdx, acceptsIdx + 2500);
    if (/accepts:\s*z\./i.test(window.slice(0, 80)))
        return out;
    if (/build_payment_requirements/.test(content))
        return out;
    if (/extra\s*:\s*\{[^}]*\bname\b[^}]*\bversion\b/is.test(window))
        return out;
    if (/extra\s*:\s*\{[^}]*\bversion\b[^}]*\bname\b/is.test(window))
        return out;
    const hasExplicitAmount = /\b(amount|maxAmountRequired|asset)\s*:/i.test(window) && !/\bprice\s*:/i.test(window);
    if (!hasExplicitAmount)
        return out;
    const line = content.slice(0, acceptsIdx).split("\n").length;
    push(out, "eip712_extra_missing", lines, line);
    return out;
}
const SETTLE_DEFINITION = /\b(?:def|function)\s+settle\s*\(|^\s*(?:(?:public|private|protected|static|async|abstract|override)\s+)*settle\s*\([^()]*\)\s*(?::[^;{]*)?[{;]\s*$|^\s*async\s+settle\s*\($/;
function nonceReuseUnprotected(content, lines) {
    if (!/\bsettle\s*\(/.test(content))
        return [];
    const guards = /payment_already_used|usedNonces|nonceCache|seenNonces|used_nonces|usedAuthorization|Set\s*\(|new\s+Map\s*\(/i;
    if (guards.test(content))
        return [];
    // A line that defines settle(...) or names it in a comment does not call it.
    const idx = lines.findIndex((l) => /\bsettle\s*\(/.test(l) && !SETTLE_DEFINITION.test(l) && !/^\s*(?:\/\/|\/?\*|#)/.test(l));
    if (idx < 0)
        return [];
    return [{ id: "nonce_reuse_unprotected", line: idx + 1, excerpt: lineExcerpt(lines, idx + 1) }];
}
function isMiddlewareUseLine(line) {
    if (/^\s*import\b/.test(line))
        return false;
    return /paymentMiddleware|withX402|payment_middleware|x402ResourceServer/.test(line);
}
function resourceNotBound(content, lines) {
    const out = [];
    const manual402 = /\bstatus\s*\(\s*402/.test(content) || /\bres\.status\s*\(\s*402/.test(content);
    if (manual402 &&
        !/resource\s*[:=]/i.test(content) &&
        !/paymentMiddleware|withX402|payment_middleware/.test(content)) {
        if (!/req\.(originalUrl|url|path)|request\.url|request\.nextUrl/.test(content)) {
            const line = lines.findIndex((l) => /status\s*\(\s*402|PaymentRequired/.test(l)) + 1;
            if (line > 0)
                push(out, "resource_not_bound", lines, line);
        }
    }
    return out;
}
function bodyBeforePaymentGate(content, lines) {
    const out = [];
    const payGate = lines.findIndex((l) => isMiddlewareUseLine(l));
    if (payGate >= 0) {
        const bodyReturn = lines.findIndex((l, i) => i < payGate && /\bres\.(json|send)\s*\(/.test(l) && !/\/\/.*vet402-audit-ignore/.test(l));
        if (bodyReturn >= 0 && bodyReturn < payGate) {
            push(out, "body_before_payment_gate", lines, bodyReturn + 1);
        }
    }
    out.push(...resourceNotBound(content, lines));
    return out;
}
const PAYMENT_INTEGRATION_MARKERS = /accepts|paymentMiddleware|withX402|x402ResourceServer|RouteConfig|PaymentOption|maxAmountRequired|PaymentRequired/i;
const PRICE_FIELD_NAMES = ["maxAmountRequired", "amount", "price", "asset", "network"];
/** True when the expression reads seller-facing input (Express, Next, Hono, URL APIs). */
function expressionReadsRequest(expr) {
    const e = expr.trim();
    if (!e)
        return false;
    if (/\breq\.(body|query|params|headers)\b/.test(e))
        return true;
    if (/\brequest\.(body|headers|nextUrl)\b/.test(e))
        return true;
    if (/\brequest\.json\s*\(/.test(e))
        return true;
    if (/\bc\.req\.(query|param|json|parseBody)\b/.test(e))
        return true;
    if (/\bc\.req\.(?:query|param)\s*\(/.test(e))
        return true;
    if (/\bsearchParams\.(?:get|has|getAll)\s*\(/.test(e))
        return true;
    if (/\bURLSearchParams\b/.test(e) && /\bget\s*\(/.test(e))
        return true;
    if (/\bBody\s*\(|\bQuery\s*\(/.test(e))
        return true;
    return false;
}
function isPureCoercion(expr) {
    const v = expr.trim();
    return /^(?:Number|String|BigInt|parseInt|parseFloat)\s*\(/.test(v) || /^[+-]\s*[\w$]/.test(v);
}
/** Request or tainted value used only as a lookup key (table[sKU], db.price(sku)) is not treated as the field value. */
function valueIsOnlyLookupKey(expr, tainted) {
    const v = expr.trim();
    const bracket = v.match(/^([a-zA-Z_$][\w$]*)(?:\?\.)?\s*\[/);
    if (bracket) {
        const base = bracket[1];
        if (!expressionReadsRequest(base) && !tainted.has(base))
            return true;
    }
    const call = v.match(/^(?:await\s+)?([a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)*)\s*\(/);
    if (call) {
        const root = call[1].split(".")[0] ?? "";
        if (!expressionReadsRequest(root) && !tainted.has(root))
            return true;
    }
    return false;
}
function exprUsesTainted(expr, tainted) {
    const v = expr.trim().replace(/,+$/, "");
    if (!v)
        return false;
    if (/^["'`]/.test(v))
        return false;
    if (/^process\.env\b/.test(v))
        return false;
    if (/^0x[0-9a-fA-F]{6,}\b/.test(v))
        return false;
    if (valueIsOnlyLookupKey(v, tainted))
        return false;
    if (isPureCoercion(v)) {
        const inner = v.match(/^(?:Number|String|BigInt|parseInt|parseFloat)\s*\(\s*([^)]+)\)|^[+-]\s*([\w$.]+)/);
        const arg = (inner?.[1] ?? inner?.[2] ?? "").trim();
        if (arg)
            return exprUsesTainted(arg, tainted);
    }
    if (expressionReadsRequest(v))
        return true;
    const root = v.match(/^([a-zA-Z_$][\w$]*)/)?.[1];
    if (root && tainted.has(root))
        return true;
    return false;
}
function bindNameFromDestructuringChunk(chunk) {
    const trimmed = chunk.trim();
    if (!trimmed)
        return null;
    const noDefault = trimmed.split("=")[0]?.trim() ?? "";
    const colonAt = noDefault.indexOf(":");
    const bound = colonAt === -1
        ? noDefault.trim()
        : (noDefault.slice(colonAt + 1).trim().split(/\s+/)[0] ?? "");
    return /^[\w$]+$/.test(bound) ? bound : null;
}
function bindNamesFromDestructuring(inner) {
    const names = [];
    for (const part of inner.split(",")) {
        const name = bindNameFromDestructuringChunk(part);
        if (name)
            names.push(name);
    }
    return names;
}
function absorbRequestTaint(text, tainted) {
    const destructure = text.match(/\b(?:const|let|var)\s*\{([\s\S]*?)\}\s*(?::[^=]+)?\s*=\s*([\s\S]+?)(?:;)?\s*$/);
    if (destructure && expressionReadsRequest(destructure[2].replace(/[;]+$/, "").trim())) {
        for (const name of bindNamesFromDestructuring(destructure[1]))
            tainted.add(name);
    }
    const simpleAssign = text.match(/\b(?:const|let|var)\s+([\w$]+)\s*=\s*(.+)$/);
    if (simpleAssign && expressionReadsRequest(simpleAssign[2].replace(/[;]+$/, "").trim())) {
        tainted.add(simpleAssign[1]);
    }
    const reassign = text.match(/(?:^|[;,]\s*)([\w$]+)\s*=\s*(.+)$/);
    if (reassign && expressionReadsRequest(reassign[2].replace(/[;]+$/, "").trim())) {
        tainted.add(reassign[1]);
    }
}
function multilineDestructuringStatements(lines) {
    const out = [];
    let acc = "";
    let startLine = 1;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!acc) {
            if (!/\b(?:const|let|var)\s*\{/.test(line))
                continue;
            startLine = i + 1;
            acc = line;
        }
        else {
            acc += `\n${line}`;
        }
        let depth = 0;
        let sawBrace = false;
        for (const ch of acc) {
            if (ch === "{") {
                depth++;
                sawBrace = true;
            }
            else if (ch === "}")
                depth--;
        }
        if (sawBrace && depth === 0 && /\}\s*(?::[^=]+)?\s*=\s*\S/.test(acc)) {
            if (acc.includes("\n"))
                out.push({ text: acc, startLine });
            acc = "";
        }
    }
    return out;
}
function lineInAcceptsContext(lines, index) {
    if (/\baccepts\s*:/.test(lines[index] ?? ""))
        return true;
    for (let start = index; start >= Math.max(0, index - 50); start--) {
        if (!/\baccepts\s*:\s*\[/.test(lines[start] ?? ""))
            continue;
        const segment = lines.slice(start, index + 1).join("\n");
        let depth = 0;
        for (const ch of segment) {
            if (ch === "[")
                depth++;
            else if (ch === "]")
                depth--;
        }
        return depth > 0;
    }
    return false;
}
function lineInObjectLiteral(lines, index) {
    const window = lines.slice(Math.max(0, index - 6), index + 1).join("\n");
    return /[{[]/.test(window);
}
function objectShorthandField(line, lines, index, field) {
    if (!lineInObjectLiteral(lines, index))
        return false;
    return new RegExp(`\\b${field}\\s*(?:,|\\})`).test(line);
}
function paytoAndPriceFromRequest(content, lines) {
    if (!PAYMENT_INTEGRATION_MARKERS.test(content))
        return [];
    const out = [];
    const tainted = new Set();
    for (const stmt of multilineDestructuringStatements(lines)) {
        if (/\/\/.*vet402-audit-ignore/.test(stmt.text))
            continue;
        absorbRequestTaint(stmt.text, tainted);
    }
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (/\/\/.*vet402-audit-ignore/.test(line))
            continue;
        absorbRequestTaint(line, tainted);
        const payToVal = line.match(/\bpayTo\s*:\s*([^,}\n]+)/);
        if (payToVal && exprUsesTainted(payToVal[1], tainted)) {
            push(out, "payto_from_request", lines, i + 1);
        }
        if (objectShorthandField(line, lines, i, "payTo") && tainted.has("payTo")) {
            push(out, "payto_from_request", lines, i + 1);
        }
        for (const field of PRICE_FIELD_NAMES) {
            const m = line.match(new RegExp(`\\b${field}\\s*:\\s*([^,}\\n]+)`));
            if (m && exprUsesTainted(m[1], tainted)) {
                push(out, "price_from_request", lines, i + 1);
            }
            if (objectShorthandField(line, lines, i, field) && tainted.has(field)) {
                push(out, "price_from_request", lines, i + 1);
            }
        }
        const spread = line.match(/\.\.\.\s*([^,}\n]+)/);
        if (spread &&
            lineInAcceptsContext(lines, i) &&
            (expressionReadsRequest(spread[1]) || exprUsesTainted(spread[1], tainted))) {
            push(out, "payto_from_request", lines, i + 1);
            push(out, "price_from_request", lines, i + 1);
        }
    }
    return out;
}
/** A line that puts a testnet value into a network, chain or asset setting, or registers one with the x402 server. */
const NETWORK_SETTING = /(?:\b|_)(?:networks?|chain|chain_?id|asset)\b["'`]?\s*(?::(?!:)|=(?!=))|\.register\s*\(/i;
/** Imports, comments, log text, type unions, lookup tables and explorer links name testnets without offering one to a buyer. */
function setsTestnet(line) {
    const code = line.trim().replace(/\s(?:\/\/|#).*$/, "");
    if (/^(?:\/\/|\/\*|\*|#|import\b|from\b|type\b|console\.|print\s*\()/.test(code))
        return false;
    const at = code.search(NETWORK_SETTING);
    return at !== -1 && TESTNET_MARKERS.test(code.slice(at));
}
function testnetLeftInConfig(content, lines) {
    const out = [];
    if (!TESTNET_MARKERS.test(content))
        return out;
    if (/NODE_ENV\s*===?\s*["'`]test["'`]|pytest|TESTNET_ONLY/i.test(content))
        return out;
    for (let i = 0; i < lines.length; i++) {
        if (setsTestnet(lines[i])) {
            push(out, "testnet_left_in_config", lines, i + 1);
        }
    }
    return out;
}
const TRANSPORT_POST = /\/(messages|sse|health|webhook|webhooks|callback|admin)\b|handlePostMessage|transport\.handle/i;
function postInputUndeclared(content, lines) {
    const hasPost = /\b(app|router)\.(post|all)\s*\(/i.test(content) ||
        /@app\.post\b/i.test(content) ||
        /methods\s*:\s*\[\s*["'`]POST["'`]/i.test(content) ||
        /export\s+(async\s+)?function\s+POST\b/.test(content);
    if (!hasPost)
        return [];
    if (!/paymentMiddleware|withX402|payment_middleware|x402ResourceServer/.test(content))
        return [];
    if (/inputSchema|outputSchema|bazaar\.info\.input|"input"\s*:|'input'\s*:|input\s*:/.test(content))
        return [];
    const idx = lines.findIndex((l) => {
        if (!/^\s*import\b/.test(l) && (/\bpost\s*\(/i.test(l) || /@app\.post/i.test(l) || /function\s+POST/.test(l))) {
            return !TRANSPORT_POST.test(l);
        }
        return false;
    });
    if (idx < 0)
        return [];
    const routeKey = lines[idx].match(/["'`](POST\s+[^"'`]+|\/[^"'`]+)["'`]/i)?.[1];
    if (routeKey && /paymentMiddleware|withX402/.test(content)) {
        const escaped = routeKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        if (new RegExp(escaped).test(content) && /input|body|schema/i.test(content))
            return [];
    }
    return [{ id: "post_input_undeclared", line: idx + 1, excerpt: lineExcerpt(lines, idx + 1) }];
}
function resourceUrlMismatch(content, lines) {
    const out = [];
    const resourceRe = /resource\s*:\s*["'`]([^"'`]+)["'`]/g;
    const routeRe = /["'`](\/[^"'`?]+)["'`]\s*:\s*\{/g;
    const routes = [];
    let m;
    while ((m = routeRe.exec(content)) !== null)
        routes.push(m[1]);
    while ((m = resourceRe.exec(content)) !== null) {
        const resource = m[1];
        try {
            const path = new URL(resource, "https://example.com").pathname;
            if (routes.length > 0 && !routes.some((r) => r === path || resource.endsWith(r))) {
                const line = content.slice(0, m.index).split("\n").length;
                push(out, "resource_url_mismatch", lines, line);
            }
        }
        catch {
            /* ignore malformed resource */
        }
    }
    return out;
}
/** The result goes to the caller before anything settles: return x.verify(...), or const r = x.verify(...) then return r / res.json(r). */
function handsResultBack(lines, i) {
    if (/\breturn\b[^;]*\.verify\s*\(/.test(lines[i]))
        return true;
    const name = /([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:await\s+)?[\w$.]+\.verify\s*\(/.exec(lines[i])?.[1];
    if (!name)
        return false;
    for (const line of lines.slice(i + 1, i + 12)) {
        if (/\bsettle\b/.test(line))
            return false;
        const given = /(?:\breturn\s+|\.json\s*\(\s*)([A-Za-z_$][\w$]*)/.exec(line)?.[1];
        if (given === name)
            return true;
    }
    return false;
}
function facilitatorVerifyIgnored(content, lines) {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!/\.verify\s*\(/.test(line))
            continue;
        if (/nacl|siwe|sign\.detached|detached\.verify|ownership-proof/i.test(line))
            continue;
        const window = lines.slice(i, i + 12).join("\n");
        if (!/\bsettle\b|PAYMENT|x402|facilitat|paid\s*\(/i.test(window))
            continue;
        if (handsResultBack(lines, i))
            continue;
        if (!/isValid|is_valid|valid\s*===?\s*true|success\s*===?\s*true/.test(window)) {
            push(out, "facilitator_verify_ignored", lines, i + 1);
        }
    }
    return out;
}
function settleFailureStillServes(lines) {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
        if (!/catch\s*\(/.test(lines[i]))
            continue;
        const window = lines.slice(i, Math.min(lines.length, i + 15)).join("\n");
        if (/settle/i.test(window) &&
            /\bres\.(json|send)\s*\(/.test(window) &&
            !/\bres\.status\s*\(\s*5/.test(window)) {
            push(out, "settle_failure_still_serves", lines, i + 1);
        }
    }
    return out;
}
function validateBefore402(content, lines) {
    const payIdx = lines.findIndex((l) => isMiddlewareUseLine(l) || (!/^\s*import\b/.test(l) && /\bapp\.use\s*\(\s*paymentMiddleware/.test(l)));
    const validateIdx = lines.findIndex((l) => !/^\s*import\b/.test(l) &&
        (/\bfunction\s+validate/i.test(l) ||
            /\b(validateBody|assertBody|checkBody|parseBody)\b/i.test(l) ||
            /\.(parse|safeParse)\s*\(/.test(l)));
    if (payIdx < 0 || validateIdx < 0)
        return [];
    if (validateIdx < payIdx) {
        return [{ id: "validate_before_402", line: validateIdx + 1, excerpt: lineExcerpt(lines, validateIdx + 1) }];
    }
    return [];
}
function paytoBurn(lines) {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
        if (BURN_PAYTO.test(lines[i]))
            push(out, "payto_burn_or_zero", lines, i + 1);
    }
    return out;
}
function amountNotIntegerString(lines) {
    const out = [];
    const re = /amount\s*:\s*["'`][0-9]*\.[0-9]+["'`]/;
    for (let i = 0; i < lines.length; i++) {
        if (re.test(lines[i]))
            push(out, "amount_not_integer_string", lines, i + 1);
    }
    return out;
}
export function scanFileContent(relativePath, content) {
    const lines = content.split(/\r?\n/);
    const merged = [
        ...settleBeforeValidation(lines),
        ...eip712ExtraMissing(relativePath, content, lines),
        ...nonceReuseUnprotected(content, lines),
        ...bodyBeforePaymentGate(content, lines),
        ...paytoAndPriceFromRequest(content, lines),
        ...testnetLeftInConfig(content, lines),
        ...postInputUndeclared(content, lines),
        ...resourceUrlMismatch(content, lines),
        ...facilitatorVerifyIgnored(content, lines),
        ...settleFailureStillServes(lines),
        ...validateBefore402(content, lines),
        ...paytoBurn(lines),
        ...amountNotIntegerString(lines),
    ];
    const seen = new Set();
    return merged.filter((f) => {
        const key = `${f.id}:${f.line}`;
        if (seen.has(key))
            return false;
        seen.add(key);
        if (!ruleMeta(f.id))
            return false;
        void relativePath;
        return true;
    });
}
export function worstSeverity(ids) {
    const order = ["high", "medium", "low"];
    for (const sev of order) {
        if (ids.some((f) => ruleMeta(f.id)?.severity === sev))
            return sev;
    }
    return null;
}
