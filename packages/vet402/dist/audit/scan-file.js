import { ruleMeta } from "./catalog.js";
const TESTNET_MARKERS = /eip155:84532|eip155:11155111|sepolia|base-sepolia|fuji|amoy|testnet|holesky|goerli|devnet|solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1|solana:4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z|cardano:preprod|tvm:-3\b|algorand:SGO1GKSzyE7IEPItTxCByw9x8FmnrCDe|aptos:2\b|casper:casper-test|ccd:4221332d34e1694168c2a0c0b3fd0f27|0x036CbD53842c5426634e7929541eC2318f3dCF7e/i;
/** Testnet chain ids written as a number. They count behind a chain or network setting. */
const TESTNET_CHAIN_NUMBER = /\b(?:84532|11155111|421614|11155420|80002|43113)\b/;
const BURN_PAYTO = /payTo\s*:\s*["'`]0x0{40}["'`]|payTo\s*=\s*["'`]0x0{40}["'`]/i;
/**
 * The text comes from strangers, so the work is bounded here and handed out in small steps:
 *   one line        a pattern sees at most MAX_LINE_CHARS of it. That is what bounds the patterns that go over a line twice.
 *   joined lines    at most MAX_JOINED_CHARS. Longer ones are left alone.
 *   whole file      only patterns that go over it once.
 * A rule is a generator. It yields after a few lines, so a server can stop between two steps and serve others.
 */
export const MAX_LINE_CHARS = 2_000;
const MAX_JOINED_CHARS = 2_000;
/** A step is one long line or 16 short ones. */
const stepEnds = (i, line) => (i & 15) === 15 || line.length > 200;
function* findLine(lines, test, end = lines.length) {
    for (let i = 0; i < end; i++) {
        if (stepEnds(i, lines[i]))
            yield;
        if (test(lines[i], i))
            return i;
    }
    return -1;
}
/** A // comment on this line tells the audit to pass over it. */
function saysIgnore(text) {
    const at = text.indexOf("//");
    return at !== -1 && text.includes("vet402-audit-ignore", at + 2);
}
function lineExcerpt(lines, line) {
    const raw = lines[line - 1] ?? "";
    const t = raw.trim();
    return t.length > 120 ? `${t.slice(0, 117)}...` : t;
}
/** Findings of one file, each rule and line once. A rule with more than maxPerRule stops. */
class Hits {
    maxPerRule;
    list = [];
    cutRules = new Set();
    seen = new Set();
    perRule = new Map();
    constructor(maxPerRule) {
        this.maxPerRule = maxPerRule;
    }
    /** True once a match beyond maxPerRule was seen. The rule's loop ends there. */
    stopped(id) {
        return this.cutRules.has(id);
    }
    get cut() {
        return this.cutRules.size > 0;
    }
    add(id, lines, line) {
        const key = `${id}:${line}`;
        if (this.seen.has(key))
            return;
        const n = this.perRule.get(id) ?? 0;
        if (n >= this.maxPerRule) {
            this.cutRules.add(id);
            return;
        }
        this.seen.add(key);
        this.perRule.set(id, n + 1);
        this.list.push({ id, line, excerpt: lineExcerpt(lines, line) });
    }
}
function* settleBeforeValidation(out, lines) {
    const settleRe = /\b(settle|settlePayment)\s*\(/;
    const badStatusRe = /\b(status|sendStatus)\s*\(\s*(400|405|422)\b/;
    for (let i = 0; i < lines.length && !out.stopped("settle_before_validation"); i++) {
        if (stepEnds(i, lines[i]))
            yield;
        if (!settleRe.test(lines[i]))
            continue;
        const settleLine = i + 1;
        for (let j = i + 1; j < Math.min(lines.length, i + 40); j++) {
            if (stepEnds(j, lines[j]))
                yield;
            if (badStatusRe.test(lines[j])) {
                out.add("settle_before_validation", lines, settleLine);
                break;
            }
        }
    }
}
const ACCEPTS_VALUE = /\baccepts(?:["'`]?\s*(?::\s*[A-Za-z_$][\w$.<>[\]| ]{0,80}=(?!=|>)|:|=(?!=|>))|\.push\s*\()\s*/g;
const GAP = "(?:\\s|//[^\\n]*\\n|/\\*[^*]{0,300}\\*/)*";
/** The value starts with an object: { , [{ , [ then a comment then { , or list.map(x => ({ . */
const WRITTEN_TERMS = new RegExp(`^(?:\\[${GAP}(?:\\.\\.\\.)?)?(?:\\{|dict\\(|[\\w$.]{1,80}(?:\\([^()]{0,80}\\))?\\s*\\.map\\(\\s*(?:async\\s*)?\\(?[\\w$\\s,:{}]{0,80}\\)?\\s*=>\\s*\\(?\\s*\\{)`);
const TERMS_BY_NAME = /^\[?\s*(?:this\.)?([A-Za-z_$][\w$]{0,60})\s*[\],;})]/;
const MAX_ACCEPTS = 40;
/** Runs of spaces and empty lines as one, so that no pattern goes over them again and again. */
const squeeze = (text) => text.replace(/[^\S\n]+/g, " ").replace(/\n\s+/g, "\n");
/** extra: { name, version } in either order. */
function namesTokenDomain(terms) {
    for (const m of terms.matchAll(/extra\s*:\s*\{([^}]*)/gi))
        if (/\bname\b/i.test(m[1]) && /\bversion\b/i.test(m[1]))
            return true;
    return false;
}
/** True for payment terms with an amount or asset and no extra.name and extra.version. A type such as amount: string has no terms. */
function termsLackExtra(terms) {
    if (/\b(?:amount|maxAmountRequired|asset)\s*\??\s*:\s*(?:string|number|bigint|Address|z\.)/.test(terms))
        return false;
    if (namesTokenDomain(terms))
        return false;
    return /\b(amount|maxAmountRequired|asset)\s*:/i.test(terms) && !/\bprice\s*:/i.test(terms);
}
function* eip712ExtraMissing(out, relativePath, content, lines) {
    if (/\.(test|spec)\.[cm]?[jt]sx?$|\.test\.py$/i.test(relativePath))
        return;
    if (!/eip155:/i.test(content))
        return;
    if (/build_payment_requirements/.test(content))
        return;
    let tried = 0;
    const byName = new Map();
    for (const m of content.matchAll(ACCEPTS_VALUE)) {
        yield;
        if (++tried > MAX_ACCEPTS)
            return;
        const end = m.index + 2500;
        const value = squeeze(content.slice(m.index + m[0].length, end));
        let lacks;
        if (WRITTEN_TERMS.test(value))
            lacks = termsLackExtra(value);
        else {
            // accepts: [terms] with terms = { ... } in the same file.
            const name = TERMS_BY_NAME.exec(value)?.[1];
            if (!name)
                continue;
            if (!byName.has(name)) {
                const at = content.search(new RegExp(`(?:^|[^\\w$])${name.replace(/\$/g, "\\$&")}\\s*(?::[^=\\n]{1,80})?=\\s*(?:\\[\\s*)?\\{`));
                byName.set(name, at !== -1 && termsLackExtra(squeeze(content.slice(at, at + 2500))));
            }
            lacks = byName.get(name);
        }
        if (!lacks)
            continue;
        out.add("eip712_extra_missing", lines, content.slice(0, m.index).split("\n").length);
        return;
    }
}
/** def settle(, function settle(, a method that opens its body on this line, or a typed signature. settle(payment); is a call. For a trimmed line. */
const METHOD = "^(?:(?:public|private|protected|static|async|abstract|override)\\s+)*settle\\s*\\([^()]*\\)\\s*";
const SETTLE_DEFINITION = new RegExp(`\\b(?:def|function)\\s+settle\\s*\\(|${METHOD}(?::[^;{]*)?\\{$|${METHOD}:\\s*\\w[^;{]*;?$|^async\\s+settle\\s*\\($`);
/** settle( with its parameters on the next lines and ): Result or ) { at the end is a signature. */
function signatureOverLines(lines, index) {
    if (!/^\s*settle\s*\($/.test(lines[index].trimEnd()))
        return false;
    const end = lines.slice(index + 1, index + 12).find((l) => /^\s*\)/.test(l));
    return end !== undefined && /^\s*\)\s*(?::|\{)/.test(end);
}
function* nonceReuseUnprotected(out, content, lines) {
    if (!/\bsettle\s*\(/.test(content))
        return;
    const guards = /payment_already_used|usedNonces|nonceCache|seenNonces|used_nonces|usedAuthorization|Set\s*\(|new\s+Map\s*\(/i;
    if (guards.test(content))
        return;
    // A line that defines settle(...) or names it in a comment does not call it.
    const idx = yield* findLine(lines, (l, i) => /\bsettle\s*\(/.test(l) && !/^\s*(?:\/\/|\/?\*|#)/.test(l) && !SETTLE_DEFINITION.test(l.trim()) && !signatureOverLines(lines, i));
    if (idx < 0)
        return;
    out.add("nonce_reuse_unprotected", lines, idx + 1);
}
function isMiddlewareUseLine(line) {
    if (/^\s*import\b/.test(line))
        return false;
    return /paymentMiddleware|withX402|payment_middleware|x402ResourceServer/.test(line);
}
function* resourceNotBound(out, content, lines) {
    if (!/\bstatus\s*\(\s*402/.test(content))
        return;
    if (/resource\s*[:=]/i.test(content) || /paymentMiddleware|withX402|payment_middleware/.test(content))
        return;
    if (/req\.(originalUrl|url|path)|request\.url|request\.nextUrl/.test(content))
        return;
    const line = yield* findLine(lines, (l) => /status\s*\(\s*402|PaymentRequired/.test(l));
    if (line >= 0)
        out.add("resource_not_bound", lines, line + 1);
}
function* bodyBeforePaymentGate(out, content, lines) {
    const payGate = yield* findLine(lines, isMiddlewareUseLine);
    if (payGate >= 0) {
        const bodyReturn = yield* findLine(lines, (l) => /\bres\.(json|send)\s*\(/.test(l) && !saysIgnore(l), payGate);
        if (bodyReturn >= 0)
            out.add("body_before_payment_gate", lines, bodyReturn + 1);
    }
    yield* resourceNotBound(out, content, lines);
}
const PAYMENT_INTEGRATION_MARKERS = /accepts|paymentMiddleware|withX402|x402ResourceServer|RouteConfig|PaymentOption|maxAmountRequired|PaymentRequired/i;
const PRICE_FIELD_NAMES = ["maxAmountRequired", "amount", "price", "asset", "network"];
const perField = (pattern) => Object.fromEntries(["payTo", ...PRICE_FIELD_NAMES].map((f) => [f, new RegExp(pattern(f))]));
const FIELD_VALUE = perField((f) => `\\b${f}\\s*:\\s*([^,}\\n]+)`);
const FIELD_SHORTHAND = perField((f) => `\\b${f}\\s*(?:,|\\})`);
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
/** Finds the } that ends a destructuring: } = value or } : Type = value. Goes over the text once. */
function assignedAfterBrace(text, from) {
    const close = /\}\s*([:=])/g;
    close.lastIndex = from;
    for (let m = close.exec(text); m; m = close.exec(text)) {
        let eq = m.index + m[0].length - 1;
        if (m[1] === ":") {
            if (text[eq + 1] === "=")
                continue;
            eq = text.indexOf("=", eq + 2);
            if (eq === -1)
                return null;
        }
        const value = text.slice(eq + 1).search(/\S/);
        return value === -1 ? null : { brace: m.index, value: eq + 1 + value };
    }
    return null;
}
/** text has at most MAX_JOINED_CHARS. */
function absorbRequestTaint(text, tainted) {
    const open = /\b(?:const|let|var)\s*\{/.exec(text);
    const assigned = open && assignedAfterBrace(text, open.index + open[0].length);
    if (assigned && expressionReadsRequest(text.slice(assigned.value))) {
        for (const name of bindNamesFromDestructuring(text.slice(open.index + open[0].length, assigned.brace)))
            tainted.add(name);
    }
    const simpleAssign = text.match(/\b(?:const|let|var)\s+([\w$]+)\s*=\s*(.+)$/);
    if (simpleAssign && expressionReadsRequest(simpleAssign[2])) {
        tainted.add(simpleAssign[1]);
    }
    const reassign = text.match(/(?:^|[;,]\s*)([\w$]+)\s*=\s*(.+)$/);
    if (reassign && expressionReadsRequest(reassign[2])) {
        tainted.add(reassign[1]);
    }
}
/** A destructuring written over more lines than this is left alone, so an unclosed brace does not pull in the whole file. */
const MAX_DESTRUCTURING_LINES = 60;
/** Reads the names out of every destructuring that is written over several lines. */
function* absorbMultilineDestructuring(lines, tainted) {
    let acc = [];
    let chars = 0;
    let depth = 0;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (stepEnds(i, line))
            yield;
        if (acc.length === 0) {
            if (!/\b(?:const|let|var)\s*\{/.test(line))
                continue;
            chars = depth = 0;
        }
        acc.push(line);
        chars += line.length + 1;
        if (acc.length > MAX_DESTRUCTURING_LINES || chars > MAX_JOINED_CHARS) {
            acc = [];
            continue;
        }
        for (const ch of line) {
            if (ch === "{")
                depth++;
            else if (ch === "}")
                depth--;
        }
        if (depth !== 0)
            continue;
        const text = acc.join("\n");
        if (assignedAfterBrace(text, 0) === null)
            continue;
        if (acc.length > 1 && !saysIgnore(text))
            absorbRequestTaint(text, tainted);
        acc = [];
    }
}
/** Looks at up to 51 lines of MAX_LINE_CHARS. */
function lineInAcceptsContext(lines, index) {
    if (/\baccepts\s*:/.test(lines[index]))
        return true;
    for (let start = index; start >= Math.max(0, index - 50); start--) {
        if (!/\baccepts\s*:\s*\[/.test(lines[start]))
            continue;
        let depth = 0;
        for (let i = start; i <= index; i++) {
            for (const ch of lines[i]) {
                if (ch === "[")
                    depth++;
                else if (ch === "]")
                    depth--;
            }
        }
        return depth > 0;
    }
    return false;
}
function objectShorthandField(lines, index, field) {
    if (!FIELD_SHORTHAND[field].test(lines[index]))
        return false;
    return lines.slice(Math.max(0, index - 6), index + 1).some((l) => /[{[]/.test(l));
}
function* paytoAndPriceFromRequest(out, content, lines) {
    if (!PAYMENT_INTEGRATION_MARKERS.test(content))
        return;
    const tainted = new Set();
    yield* absorbMultilineDestructuring(lines, tainted);
    for (let i = 0; i < lines.length && !(out.stopped("payto_from_request") && out.stopped("price_from_request")); i++) {
        const line = lines[i];
        if (stepEnds(i, line))
            yield;
        if (saysIgnore(line))
            continue;
        absorbRequestTaint(line, tainted);
        const payToVal = line.match(FIELD_VALUE.payTo);
        if (payToVal && exprUsesTainted(payToVal[1], tainted)) {
            out.add("payto_from_request", lines, i + 1);
        }
        if (tainted.has("payTo") && objectShorthandField(lines, i, "payTo")) {
            out.add("payto_from_request", lines, i + 1);
        }
        for (const field of PRICE_FIELD_NAMES) {
            const m = line.match(FIELD_VALUE[field]);
            if (m && exprUsesTainted(m[1], tainted)) {
                out.add("price_from_request", lines, i + 1);
            }
            if (tainted.has(field) && objectShorthandField(lines, i, field)) {
                out.add("price_from_request", lines, i + 1);
            }
        }
        const spread = line.match(/\.\.\.\s*([^,}\n]+)/);
        if (spread &&
            (expressionReadsRequest(spread[1]) || exprUsesTainted(spread[1], tainted)) &&
            lineInAcceptsContext(lines, i)) {
            out.add("payto_from_request", lines, i + 1);
            out.add("price_from_request", lines, i + 1);
        }
    }
}
/** The left side of a setting: network, defaultNetwork, X402_NETWORK, networkId, evmNetwork, chain, asset, facilitatorUrl. */
const SETTING_NAME = /(?:networks?(?:_?(?:ids?|name|env))?|chains?(?:_?ids?)?|assets?|(?:usdc|token|usdc_?contract)_?address|facilitator(?:_?url)?|\bdefault)["'`]?\]?\s*(?::(?!:)|=(?![=>])|\?\?=|\|\|=)/i;
/** network || "base-sepolia": the testnet is what a caller gets when nothing is set. */
const FALLBACK = /(?:\|\||\?\?)\s*(?!process\.|\w*(?:RPC|URL)|[\w.]+\.testnet\b)(["'`]?[A-Za-z_$][\w:.$/-]*(?:\[["'`][\w:-]+["'`]\])?)/g;
/** rpcUrl: "https://sepolia.base.org". A constant named after the testnet is a table entry and does not count. */
const RPC_ADDRESS = /(?<!devnet_?|testnet_?|sepolia_?|fuji_?|amoy_?)rpc(?:_?url)?["'`]?\s*(?::|=(?!=)).*(["'`]https?:\/\/[^"'`]+)/i;
/** os.getenv("X402_NETWORK", TESTNET): the second argument is what a caller gets when nothing is set. */
const ENV_DEFAULT = /(?:getenv|environ\.get)\(\s*["']\w*(?:NETWORK|CHAIN|RPC)\w*["']\s*,\s*([^)]+)/i;
/** routes("$0.01", "base-sepolia"): a price and a testnet in one call. */
const PRICED_CALL = /["'`]\$\d[\d.]*["'`]\s*,\s*["'`]([\w:-]+)["'`]/;
const REGISTERS = /\.register(?:V1)?\s*\(|\bnetworks?\w*\.(?:push|add)\s*\(|\b(?:paymentMiddleware|withX402|routes?|PaymentOption)\s*\(/;
/** facilitator.register( with its first argument on the next line. */
const CALL_LEFT_OPEN = /(?:\.register(?:V1)?|requirements|paymentMiddleware|withX402|PaymentOption)\s*\($/i;
const TESTNET_SWITCHED_ON = /\btestnet["'`]?\s*(?:[:=]\s*|=[^=;]*(?:\?\?|\|\||\belse)\s*)true\b/i;
/** recipient["solana-devnet"] = address: the shop takes money there. */
const KEYED_BY_TESTNET = /[\w)\]]\[\s*["'`]([\w:-]+)["'`](?:\s+as\s+[\w.]+)?\s*\]\s*=(?!=)/;
/** createSignerSepolia(key), createSigner("base-sepolia", key): where a server that verifies or settles does it. */
const SIGNS_OR_READS_ON = /\bcreate(?:Signer|Client)(\w*\s*\(\s*(?:["'`][\w:-]+)?)/;
const NO_SETTING = /^(?:\/\/|\/\*|\*|#|import\b|from\b|(?:export\s+)?(?:declare\s+)?type\b|(?:console|logger|log)\.|print\s*\()/;
const TYPE_UNION = /[:=]\s*["'][\w:-]+["']\s*\|\s*["']/;
const LIST_ITEM = /^["'`]?[\w$.:-]+["'`]?\s*,?$/;
/** Lines looked back over from a value that stands alone on its line. */
const MAX_LOOK_BACK = 20;
/** isTestnet, includeTestnets, IS_TESTNET: a yes or no the program works out, with no network in it. */
const TESTNET_FLAG = /\b(?:is|include|use|prefer)_?testnets?\b(?:\([^()]*\))?/gi;
/** testnet ? baseSepolia : base follows the network somebody else chose. */
const PICKS_BY_NETWORK = /^\s*[({]?(?:testnet|is_?mainnet|[\w.]*network\s*===?\s*["'][\w:-]+["'])?\s*\?(?![?.])/i;
const CAST_TO_UNION = /\bas\s+["'][\w:-]+["'](?:\s*\|\s*["'][\w:-]+["'])+/g;
function codeOf(line) {
    return line.trim().replace(/\s(?:\/\/|#).*$/, "").replace(CAST_TO_UNION, "").trim();
}
/** A value alone on its line belongs to the setting that a line above leaves open: network =, networks: [, or a line that ends in ??. */
function continuesSetting(lines, index, code) {
    if (!/^(?:["'`[(]|process\.env|os\.|\?\??|\|\||:|[A-Z][A-Z0-9_]+\b)/.test(code) || /^[["'`][^"'`]*["'`]\]?\s*:/.test(code))
        return false;
    // A testnet given as the argument right before the resource: requirements(price, "base-sepolia", resource).
    if (/^["'`][\w:-]+["'`],$/.test(code) && /^resource\b/.test(lines[index + 1]?.trim() ?? ""))
        return true;
    for (let i = index - 1; i >= Math.max(0, index - MAX_LOOK_BACK); i--) {
        const above = codeOf(lines[i]);
        if (above === "" || NO_SETTING.test(above))
            continue;
        if (CALL_LEFT_OPEN.test(above))
            return true;
        if (SETTING_NAME.test(above))
            return !/[{;]$/.test(above);
        const open = LIST_ITEM.test(above) || /^(?:\?|:|\|\||\()/.test(above) || /(?:\?\?|\|\||[?:=([])$/.test(above) || /^process\.env/.test(above);
        if (!open)
            return false;
    }
    return false;
}
/** Imports, comments, log text, type unions, lookup tables and explorer links name testnets without offering one to a buyer. */
function setsTestnet(lines, index, serverSide) {
    const code = codeOf(lines[index]);
    if (NO_SETTING.test(code))
        return false;
    if (TESTNET_SWITCHED_ON.test(code))
        return true;
    if (TYPE_UNION.test(code))
        return false;
    const name = SETTING_NAME.exec(code);
    const value = name ? code.slice(name.index + name[0].length).replace(TESTNET_FLAG, "") : "";
    if (PICKS_BY_NETWORK.test(value))
        return false;
    if (TESTNET_MARKERS.test(value) || (/chain|network/i.test(name?.[0] ?? "") && TESTNET_CHAIN_NUMBER.test(value)))
        return true;
    if (!TESTNET_MARKERS.test(code))
        return false;
    if ([...code.matchAll(FALLBACK)].some((m) => TESTNET_MARKERS.test(m[1])))
        return true;
    if ([RPC_ADDRESS, ENV_DEFAULT, PRICED_CALL, KEYED_BY_TESTNET, ...(serverSide ? [SIGNS_OR_READS_ON] : [])].some((re) => TESTNET_MARKERS.test(re.exec(code)?.[1] ?? "")))
        return true;
    const call = REGISTERS.exec(code);
    if (call && TESTNET_MARKERS.test(code.slice(call.index + call[0].length)))
        return true;
    return continuesSetting(lines, index, code);
}
function* testnetLeftInConfig(out, content, lines) {
    if (!TESTNET_MARKERS.test(content) && !TESTNET_CHAIN_NUMBER.test(content))
        return;
    if (/NODE_ENV\s*===?\s*["'`]test["'`]|pytest|TESTNET_ONLY/i.test(content))
        return;
    const serverSide = /\b(?:settle|verify)\s*\(/.test(content);
    for (let i = 0; i < lines.length && !out.stopped("testnet_left_in_config"); i++) {
        if (stepEnds(i, lines[i]))
            yield;
        if (setsTestnet(lines, i, serverSide)) {
            out.add("testnet_left_in_config", lines, i + 1);
        }
    }
}
const TRANSPORT_POST = /\/(messages|sse|health|webhook|webhooks|callback|admin)\b|handlePostMessage|transport\.handle/i;
function* postInputUndeclared(out, content, lines) {
    const hasPost = /\b(app|router)\.(post|all)\s*\(/i.test(content) ||
        /@app\.post\b/i.test(content) ||
        /methods\s*:\s*\[\s*["'`]POST["'`]/i.test(content) ||
        /export\s+(async\s+)?function\s+POST\b/.test(content);
    if (!hasPost)
        return;
    if (!/paymentMiddleware|withX402|payment_middleware|x402ResourceServer/.test(content))
        return;
    if (/inputSchema|outputSchema|bazaar\.info\.input|"input"\s*:|'input'\s*:|input\s*:/.test(content))
        return;
    const idx = yield* findLine(lines, (l) => {
        if (!/^\s*import\b/.test(l) && (/\bpost\s*\(/i.test(l) || /@app\.post/i.test(l) || /function\s+POST/.test(l))) {
            return !TRANSPORT_POST.test(l);
        }
        return false;
    });
    if (idx < 0)
        return;
    const routeKey = lines[idx].match(/["'`](POST\s+[^"'`]+|\/[^"'`]+)["'`]/i)?.[1];
    if (routeKey && /paymentMiddleware|withX402/.test(content) && /input|body|schema/i.test(content))
        return;
    out.add("post_input_undeclared", lines, idx + 1);
}
const MAX_RESOURCE_CHARS = 2_048;
function endsWithRoute(resource, routes) {
    for (let at = resource.indexOf("/"); at !== -1; at = resource.indexOf("/", at + 1))
        if (routes.has(resource.slice(at)))
            return true;
    return false;
}
function* resourceUrlMismatch(out, content, lines) {
    const resourceRe = /resource\s*:\s*["'`]([^"'`]+)["'`]/g;
    const routeRe = /["'`](\/[^"'`?]+)["'`]\s*:\s*\{/g;
    const routes = new Set();
    for (const m of content.matchAll(routeRe)) {
        if ((routes.size & 63) === 63)
            yield;
        if (m[1].length <= MAX_RESOURCE_CHARS)
            routes.add(m[1]);
    }
    if (routes.size === 0)
        return;
    let line = 1;
    let counted = 0;
    for (const m of content.matchAll(resourceRe)) {
        yield;
        if (out.stopped("resource_url_mismatch"))
            return;
        const resource = m[1];
        if (resource.length > MAX_RESOURCE_CHARS)
            continue;
        try {
            if (routes.has(new URL(resource, "https://example.com").pathname) || endsWithRoute(resource, routes))
                continue;
        }
        catch {
            continue; // malformed resource
        }
        for (; counted < m.index; counted++)
            if (content.charCodeAt(counted) === 10)
                line++;
        out.add("resource_url_mismatch", lines, line);
    }
}
/**
 * The result itself goes to the caller before anything settles: return x.verify(...), or const r = x.verify(...) then return r
 * or res.json(r). With .then(...), a ternary or && behind it, something else is decided from the result, so it does not count.
 */
function handsResultBack(lines, i) {
    if (/^\s*return\b[\s(]*(?:await\b[\s(]*)?[\w$.]+\.verify\s*\(/.test(lines[i])) {
        const statement = lines.slice(i, i + 8).join("\n").slice(0, MAX_JOINED_CHARS).split(/;|\n[^\S\n]*\}/)[0];
        return !/\.then\s*\(|&&|\?(?!\.)/.test(statement);
    }
    // The name sits right before the call. Further left than 300 characters nothing is looked at.
    const call = lines[i].search(/\.verify\s*\(/);
    const left = lines[i].slice(Math.max(0, call - 300), call);
    const name = /([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:await\s+)?[\w$.]+$/.exec(left)?.[1];
    if (!name)
        return false;
    for (let j = i + 1; j < Math.min(lines.length, i + 12); j++) {
        const line = lines[j];
        if (/\bsettle\b/.test(line))
            return false;
        const given = /(?:^\s*return\s+|\.json\s*\(\s*)([A-Za-z_$][\w$]*)(?:\.(?:model_dump|model_dump_json|dict|json|to_dict|toJSON)\(.*)?[\s;,)]*$/.exec(line)?.[1];
        if (given !== name)
            continue;
        // Nothing may run after res.json(r), or the caller gets more than the result.
        const next = lines.slice(j + 1, j + 40).find((l) => l.trim() !== "")?.trim() ?? "";
        return /^\s*return\b/.test(line) || next === "" || /^(?:\}|except\b|return;?$|\/\/)/.test(next);
    }
    return false;
}
const LOG_LINE = /^\s*(?:console\.\w+|logger\.\w+|log(?:\.\w+)?|print)\s*\(/;
function* facilitatorVerifyIgnored(out, lines) {
    for (let i = 0; i < lines.length && !out.stopped("facilitator_verify_ignored"); i++) {
        const line = lines[i];
        if (stepEnds(i, line))
            yield;
        if (!/\.verify\s*\(/.test(line))
            continue;
        if (/nacl|siwe|sign\.detached|detached\.verify|ownership-proof/i.test(line))
            continue;
        const next = lines.slice(i, i + 12);
        if (!next.some((l) => /\bsettle\b|PAYMENT|x402|facilitat|paid\s*\(/i.test(l)))
            continue;
        if (handsResultBack(lines, i))
            continue;
        // Writing is_valid to a log decides nothing.
        if (!next.some((l) => /isValid|is_valid|valid\s*===?\s*true|success\s*===?\s*true/.test(l) && !LOG_LINE.test(l))) {
            out.add("facilitator_verify_ignored", lines, i + 1);
        }
    }
}
function* settleFailureStillServes(out, lines) {
    for (let i = 0; i < lines.length && !out.stopped("settle_failure_still_serves"); i++) {
        if (stepEnds(i, lines[i]))
            yield;
        if (!/catch\s*\(/.test(lines[i]))
            continue;
        const next = lines.slice(i, i + 15);
        if (next.some((l) => /settle/i.test(l)) &&
            next.some((l) => /\bres\.(json|send)\s*\(/.test(l)) &&
            !next.some((l) => /\bres\.status\s*\(\s*5/.test(l))) {
            out.add("settle_failure_still_serves", lines, i + 1);
        }
    }
}
function* validateBefore402(out, lines) {
    const payIdx = yield* findLine(lines, (l) => isMiddlewareUseLine(l) || (!/^\s*import\b/.test(l) && /\bapp\.use\s*\(\s*paymentMiddleware/.test(l)));
    if (payIdx < 0)
        return;
    const validateIdx = yield* findLine(lines, (l) => !/^\s*import\b/.test(l) &&
        (/\bfunction\s+validate/i.test(l) ||
            /\b(validateBody|assertBody|checkBody|parseBody)\b/i.test(l) ||
            /\.(parse|safeParse)\s*\(/.test(l)), payIdx);
    if (validateIdx >= 0)
        out.add("validate_before_402", lines, validateIdx + 1);
}
function* paytoBurn(out, lines) {
    for (let i = 0; i < lines.length && !out.stopped("payto_burn_or_zero"); i++) {
        if (stepEnds(i, lines[i]))
            yield;
        if (BURN_PAYTO.test(lines[i]))
            out.add("payto_burn_or_zero", lines, i + 1);
    }
}
function* amountNotIntegerString(out, lines) {
    const re = /amount\s*:\s*["'`][0-9]*\.[0-9]+["'`]/;
    for (let i = 0; i < lines.length && !out.stopped("amount_not_integer_string"); i++) {
        if (stepEnds(i, lines[i]))
            yield;
        if (re.test(lines[i]))
            out.add("amount_not_integer_string", lines, i + 1);
    }
}
/** The scan in small steps. scanFile runs them all at once. */
export function* scanFileSteps(relativePath, content, maxPerRule = Infinity) {
    const lines = content.split(/\r?\n/);
    let longLines = false;
    for (let i = 0; i < lines.length; i++) {
        if (lines[i].length <= MAX_LINE_CHARS)
            continue;
        lines[i] = lines[i].slice(0, MAX_LINE_CHARS);
        longLines = true;
    }
    const out = new Hits(maxPerRule);
    const rules = [
        settleBeforeValidation(out, lines),
        eip712ExtraMissing(out, relativePath, content, lines),
        nonceReuseUnprotected(out, content, lines),
        bodyBeforePaymentGate(out, content, lines),
        paytoAndPriceFromRequest(out, content, lines),
        testnetLeftInConfig(out, content, lines),
        postInputUndeclared(out, content, lines),
        resourceUrlMismatch(out, content, lines),
        facilitatorVerifyIgnored(out, lines),
        settleFailureStillServes(out, lines),
        validateBefore402(out, lines),
        paytoBurn(out, lines),
        amountNotIntegerString(out, lines),
    ];
    for (const rule of rules) {
        yield;
        yield* rule;
    }
    return { findings: out.list, cut: out.cut, longLines };
}
/** Runs every step without a pause. */
export function runSteps(steps) {
    for (;;) {
        const step = steps.next();
        if (step.done)
            return step.value;
    }
}
export function scanFile(relativePath, content, maxPerRule = Infinity) {
    return runSteps(scanFileSteps(relativePath, content, maxPerRule));
}
export function scanFileContent(relativePath, content) {
    return scanFile(relativePath, content).findings;
}
export function worstSeverity(ids) {
    const order = ["high", "medium", "low"];
    for (const sev of order) {
        if (ids.some((f) => ruleMeta(f.id)?.severity === sev))
            return sev;
    }
    return null;
}
