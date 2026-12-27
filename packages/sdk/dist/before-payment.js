/**
 * A payment hook for clients that can ask vet402 before the wallet signs.
 *
 * `vet402BeforePaymentHook` returns the function those clients call with the 402 they already
 * parsed. `vet402OnPaymentRequested` returns false when the same check says not to sign.
 * Both post the 402 to `/api/v1/check/presign`. BLOCK aborts. When the caller names the accept
 * it will sign, the row is found by payTo plus every other field named (scheme, network, asset and
 * amount). It aborts if `terms_match` is false, or if other rows were checked and that one is missing
 * from the answer. `vet402OnPaymentRequested` does not
 * learn which accept the MCP client will sign: the client chooses after the hook returns, and the
 * choice can be a custom selector. The hook returns true for terms only when every accept has
 * `terms_match: true`. A mix is false. Accepts that are all unknown follow `onUnknown`. A read
 * that fails follows `onLookupError`. Both hooks look up the URL written in the 402. A 402 without a
 * URL that vet402 can look up (none, unreadable, http, local, or vet402's own API) follows `onUnknown`.
 * `vet402BeforeSign` (before-sign.ts) looks up the URL the caller called. WARN is left alone. Nothing here is imported from another
 * payment package, and nothing is signed.
 */
import { beforePayMessage, BEFORE_PAY_MESSAGE_MAX } from "./before-pay.js";
import { canonicalListingNetwork, sameAddress, } from "./terms-match.js";
import { vet402SkipsResourceLookup } from "./vet402-resource-check.js";
import { clientIdentityHeaders } from "./user-agent.js";
const DEFAULT_API = "https://vet402.com/api/v1";
const SAFE_CODE_RE = /^[a-z0-9_]{1,64}$/;
function isObject(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}
function safeCode(code, fallback) {
    return typeof code === "string" && SAFE_CODE_RE.test(code) ? code : fallback;
}
function firstCode(value, fallback) {
    const list = Array.isArray(value) ? value : [];
    return safeCode(list.find((item) => typeof item === "string"), fallback);
}
function clip(message) {
    return message.length <= BEFORE_PAY_MESSAGE_MAX ? message : message.slice(0, BEFORE_PAY_MESSAGE_MAX);
}
function termsMessage(code) {
    return clip(`vet402 says the payment terms do not match (${code}). See https://vet402.com/x402/check-a-seller`);
}
function unknownMessage(code) {
    return clip(`vet402 has no record for this URL (${code}). See https://vet402.com/x402/check-a-seller`);
}
function resourceUrlOf(paymentRequired) {
    if (!isObject(paymentRequired))
        return null;
    const resource = paymentRequired.resource;
    if (typeof resource === "string")
        return resource;
    if (isObject(resource) && typeof resource.url === "string")
        return resource.url;
    return null;
}
/** x402 v1 names the URL on each accept. The first https one, which is the one presign reads. */
function acceptResourceUrlOf(paymentRequired) {
    if (!isObject(paymentRequired))
        return null;
    for (const row of acceptsOf(paymentRequired)) {
        if (typeof row.resource === "string" && URL.canParse(row.resource) && new URL(row.resource).protocol === "https:") {
            return row.resource;
        }
    }
    return null;
}
/** vet402 lists https URLs of at most 2048 characters. */
export function isListableUrl(url) {
    return url.length <= 2048 && URL.canParse(url) && new URL(url).protocol === "https:";
}
function acceptsOf(body) {
    return Array.isArray(body.accepts) ? body.accepts.filter(isObject) : [];
}
function evmHex(value) {
    return /^0x[a-fA-F0-9]+$/i.test(value);
}
function addressEqual(a, b) {
    if (evmHex(a) && evmHex(b))
        return sameAddress(a, b);
    return a === b;
}
function readStringField(raw, ...keys) {
    for (const key of keys) {
        if (!Object.hasOwn(raw, key))
            continue;
        const v = raw[key];
        if (v === null || v === undefined)
            return { kind: "missing" };
        if (typeof v !== "string")
            return { kind: "unreadable" };
        return { kind: "value", value: v };
    }
    return { kind: "missing" };
}
/** Normalize a presign row or the caller's selection to comparable payment fields. */
function optionOf(raw) {
    if (!isObject(raw))
        return "unreadable";
    const payTo = readStringField(raw, "payTo", "pay_to");
    const scheme = readStringField(raw, "scheme");
    let network = readStringField(raw, "network");
    if (network.kind === "value") {
        const trimmed = network.value.trim();
        network = trimmed === "" ? { kind: "missing" } : { kind: "value", value: canonicalListingNetwork(trimmed) };
    }
    const asset = readStringField(raw, "asset");
    let amount = readStringField(raw, "amount");
    if (amount.kind === "missing")
        amount = readStringField(raw, "maxAmountRequired");
    return { scheme, network, asset, amount, payTo };
}
function selectionHasUnreadable(want) {
    return [want.scheme, want.network, want.asset, want.amount, want.payTo].some((f) => f.kind === "unreadable");
}
function compareNamedField(want, row, addresses) {
    if (want.kind === "missing")
        return true;
    if (want.kind === "unreadable" || row.kind === "unreadable" || row.kind === "missing")
        return false;
    if (addresses)
        return addressEqual(want.value, row.value);
    return want.value === row.value;
}
function optionsMatch(want, row) {
    if (selectionHasUnreadable(want))
        return false;
    if (want.payTo.kind !== "value" || row.payTo.kind !== "value")
        return false;
    if (!addressEqual(want.payTo.value, row.payTo.value))
        return false;
    if (!compareNamedField(want.scheme, row.scheme, false))
        return false;
    if (!compareNamedField(want.network, row.network, false))
        return false;
    if (!compareNamedField(want.asset, row.asset, true))
        return false;
    return compareNamedField(want.amount, row.amount, false);
}
function decisionFromRows(rows) {
    if (rows.length === 0)
        return "continue";
    if (rows.some((row) => row.terms_match === false)) {
        const bad = rows.find((row) => row.terms_match === false);
        return { abort: true, reason: termsMessage(firstCode(bad?.reason_codes, "terms_mismatch")) };
    }
    return rows.every((row) => row.terms_match === true) ? undefined : "continue";
}
function decideSelectedRows(accepts, selected, onUnknown) {
    const want = optionOf(selected);
    if (want === "unreadable" || selectionHasUnreadable(want)) {
        const decided = accepts.some((row) => row.terms_match === true || row.terms_match === false);
        return decided ? { abort: true, reason: termsMessage("selected_option_not_checked") } : "continue";
    }
    const rows = accepts.filter((row) => {
        const parsed = optionOf(row);
        return parsed !== "unreadable" && optionsMatch(want, parsed);
    });
    const found = decisionFromRows(rows);
    if (found !== "continue")
        return found;
    if (rows.length > 0 && onUnknown === "allow")
        return "continue";
    const decided = accepts.some((row) => row.terms_match === true || row.terms_match === false);
    return decided ? { abort: true, reason: termsMessage("selected_option_not_checked") } : "continue";
}
function decide(body, selected, onUnknown, onLookupError) {
    if (body.recommendation === "BLOCK") {
        return { abort: true, reason: beforePayMessage("BLOCK", firstCode(body.reason_codes, "block")) };
    }
    const accepts = acceptsOf(body);
    if (selected !== undefined && selected !== null) {
        const picked = decideSelectedRows(accepts, selected, onUnknown);
        if (picked !== "continue")
            return picked;
    }
    else if (accepts.length > 0 && !accepts.every((row) => row.terms_match === true)) {
        const decided = accepts.some((row) => row.terms_match === true || row.terms_match === false);
        if (decided) {
            const mismatched = accepts.find((row) => row.terms_match === false);
            return { abort: true, reason: termsMessage(firstCode(mismatched?.reason_codes, "terms_mismatch")) };
        }
    }
    if (body.network_unmatched === true) {
        if (onUnknown === "refuse")
            return { abort: true, reason: unknownMessage(firstCode(body.reason_codes, "network_unmatched")) };
        return undefined;
    }
    if (body.not_in_catalog === true) {
        if (onUnknown === "refuse")
            return { abort: true, reason: unknownMessage(firstCode(body.reason_codes, "resource_uncatalogued")) };
        return undefined;
    }
    if (body.recommendation === "ALLOW" || body.recommendation === "WARN")
        return undefined;
    if (onLookupError === "refuse")
        return { abort: true, reason: beforePayMessage("unavailable", firstCode(body.reason_codes, "evidence_unavailable")) };
    return undefined;
}
export function presignSettings(options) {
    return {
        onUnknown: options.onUnknown ?? "allow",
        onLookupError: options.onLookupError ?? "allow",
        apiBase: (options.apiBase ?? DEFAULT_API).replace(/\/$/, ""),
        apiKey: options.apiKey !== undefined && typeof options.apiKey === "string" && options.apiKey.trim() !== ""
            ? options.apiKey.trim()
            : undefined,
        fetchImpl: options.fetch ?? globalThis.fetch,
        signal: options.signal,
    };
}
export function throwIfAborted(signal) {
    if (signal?.aborted)
        throw signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
}
/** What a URL that is not looked up means for the signature. */
export function notLookedUp(settings, code) {
    return settings.onUnknown === "refuse" ? { abort: true, reason: unknownMessage(code) } : undefined;
}
/** One read of POST /check/presign. `url` null: presign takes the URL from the challenge. */
export async function readPresign(settings, challenge, url, selected) {
    const { onUnknown, onLookupError, apiBase, apiKey, fetchImpl, signal } = settings;
    const unread = () => ({
        decision: onLookupError === "refuse" ? { abort: true, reason: beforePayMessage("unavailable", "evidence_unavailable") } : undefined,
        unlisted: false,
    });
    const headers = {
        "content-type": "application/json",
        accept: "application/json",
        ...clientIdentityHeaders(),
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    };
    const networkRaw = selected?.network;
    const selectedNetwork = typeof networkRaw === "string" && networkRaw.trim() !== "" ? networkRaw.trim() : undefined;
    const presignUrl = selectedNetwork === undefined
        ? `${apiBase}/check/presign`
        : `${apiBase}/check/presign?${new URLSearchParams({ network: selectedNetwork }).toString()}`;
    let response;
    try {
        response = await fetchImpl(presignUrl, {
            method: "POST",
            headers,
            body: JSON.stringify(url === null ? { challenge } : { challenge, url }),
            signal,
            ...(apiKey ? { redirect: "manual" } : {}),
        });
    }
    catch (error) {
        if (signal?.aborted)
            throw signal.reason ?? error;
        return unread();
    }
    if (response.status === 400 && selectedNetwork !== undefined) {
        // A chain vet402 does not read: it has no record for this payment, so onUnknown decides.
        const refused = await response.json().catch(() => null);
        if (isObject(refused) && refused.error === "invalid_network") {
            return { decision: notLookedUp(settings, "invalid_network"), unlisted: false };
        }
    }
    if (!response.ok)
        return unread();
    let parsed;
    try {
        parsed = await response.json();
    }
    catch (error) {
        if (signal?.aborted)
            throw signal.reason ?? error;
        return unread();
    }
    if (!isObject(parsed))
        return unread();
    return {
        decision: decide(parsed, selected, onUnknown, onLookupError),
        unlisted: parsed.not_in_catalog === true || parsed.network_unmatched === true,
    };
}
/** Looks up the URL written in the 402. `vet402BeforeSign` looks up the URL the caller called. */
export function vet402BeforePaymentHook(options = {}) {
    const settings = presignSettings(options);
    return async (ctx) => {
        throwIfAborted(settings.signal);
        const stated = resourceUrlOf(ctx.paymentRequired);
        const url = stated ?? acceptResourceUrlOf(ctx.paymentRequired);
        if (url === null || !isListableUrl(url) || vet402SkipsResourceLookup(url, settings.apiBase)) {
            const decision = notLookedUp(settings, "url_not_looked_up");
            if (decision !== undefined)
                return decision;
            // A URL presign cannot take is also a read that failed. Local URLs and vet402's own API are left to onUnknown.
            const presignRefusesUrl = url === null || (!isListableUrl(url) && !vet402SkipsResourceLookup(url, settings.apiBase));
            return presignRefusesUrl && settings.onLookupError === "refuse"
                ? { abort: true, reason: beforePayMessage("unavailable", "url_not_looked_up") }
                : undefined;
        }
        return (await readPresign(settings, ctx.paymentRequired, stated, ctx.selectedRequirements)).decision;
    };
}
/**
 * False means do not sign. The MCP client does not say which accept it will pay, so terms allow
 * the signature only when every accept has `terms_match: true`. A mix is false.
 */
export function vet402OnPaymentRequested(options = {}) {
    const decidePayment = vet402BeforePaymentHook(options);
    return async (ctx) => {
        const decision = await decidePayment({ paymentRequired: ctx.paymentRequired });
        return decision?.abort !== true;
    };
}
