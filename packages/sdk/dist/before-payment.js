/**
 * A payment hook for clients that can ask vet402 before the wallet signs.
 *
 * `vet402BeforePaymentHook` returns the function those clients call with the 402 they already
 * parsed. `vet402OnPaymentRequested` returns false when the same check says not to sign.
 * Both post the 402 to `/api/v1/check/presign`. BLOCK aborts. When the caller names the accept
 * it will sign, that accept aborts if `terms_match` is false. `vet402OnPaymentRequested` does not
 * learn which accept the MCP client will sign: the client chooses after the hook returns, and the
 * choice can be a custom selector. The hook returns true for terms only when every accept has
 * `terms_match: true`. A mix is false. Accepts that are all unknown follow `onUnknown`. A read
 * that fails follows `onLookupError`. WARN is left alone. Nothing here is imported from another
 * payment package, and nothing is signed.
 */
import { beforePayMessage, BEFORE_PAY_MESSAGE_MAX } from "./before-pay.js";
import { normalizeAccept, sameAddress, SOLANA_MAINNET_NETWORK, TERMS_BASE_NETWORK, } from "./terms-match.js";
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
function acceptsOf(body) {
    return Array.isArray(body.accepts) ? body.accepts.filter(isObject) : [];
}
function challengeAcceptsOf(paymentRequired) {
    if (!isObject(paymentRequired))
        return [];
    return Array.isArray(paymentRequired.accepts) ? paymentRequired.accepts : [];
}
function normalizeNetworkLabel(network) {
    if (network === "base")
        return TERMS_BASE_NETWORK;
    if (network === "base-sepolia")
        return "eip155:84532";
    if (network === "solana")
        return SOLANA_MAINNET_NETWORK;
    return network;
}
function evmHex(value) {
    return /^0x[a-fA-F0-9]+$/i.test(value);
}
function addressEqual(a, b) {
    if (evmHex(a) && evmHex(b))
        return sameAddress(a, b);
    return /* MUTANT */ a.toLowerCase() === b.toLowerCase();
}
function acceptsEqual(a, b) {
    if (a.scheme !== b.scheme)
        return false;
    if (normalizeNetworkLabel(a.network) !== normalizeNetworkLabel(b.network))
        return false;
    if (!addressEqual(a.asset, b.asset))
        return false;
    if (a.amount !== b.amount)
        return false;
    if (!addressEqual(a.payTo, b.payTo))
        return false;
    return true;
}
function selectedToRaw(selected) {
    const raw = {};
    if (typeof selected.scheme === "string")
        raw.scheme = selected.scheme;
    if (typeof selected.network === "string")
        raw.network = selected.network;
    if (typeof selected.asset === "string")
        raw.asset = selected.asset;
    if (typeof selected.amount === "string")
        raw.amount = selected.amount;
    if (typeof selected.maxAmountRequired === "string")
        raw.maxAmountRequired = selected.maxAmountRequired;
    if (typeof selected.payTo === "string")
        raw.payTo = selected.payTo;
    return raw;
}
function normalizeSelected(selected) {
    return normalizeAccept(selectedToRaw(selected));
}
function presignRowToAccept(row) {
    return normalizeAccept({
        scheme: row.scheme,
        network: row.network,
        asset: row.asset,
        amount: row.amount,
        payTo: row.pay_to,
    });
}
function presignRowMatches(row, want) {
    const rowAccept = presignRowToAccept(row);
    return rowAccept !== null && acceptsEqual(rowAccept, want);
}
function presignRowsByFields(accepts, want) {
    return accepts.filter((row) => presignRowMatches(row, want));
}
function challengeIndicesFor(challengeAccepts, want) {
    const indices = [];
    challengeAccepts.forEach((raw, index) => {
        const accept = normalizeAccept(raw);
        if (accept !== null && acceptsEqual(accept, want))
            indices.push(index);
    });
    return indices;
}
function presignRowForIndex(presignAccepts, index, want) {
    const byIndex = presignAccepts.find((row) => typeof row.index === "number" && row.index === index);
    if (byIndex) {
        return presignRowMatches(byIndex, want) ? byIndex : (presignRowsByFields(presignAccepts, want)[0] ?? null);
    }
    const positional = presignAccepts[index];
    if (positional && presignRowMatches(positional, want))
        return positional;
    return presignRowsByFields(presignAccepts, want)[0] ?? null;
}
function presignRowsForPayTo(presignAccepts, payTo, network) {
    const filterNet = typeof network === "string" && network.trim() !== "" ? normalizeNetworkLabel(network.trim()) : null;
    return presignAccepts.filter((row) => {
        const rowPayTo = typeof row.pay_to === "string" ? row.pay_to : null;
        if (rowPayTo === null || !addressEqual(rowPayTo, payTo))
            return false;
        if (filterNet === null)
            return true;
        const rowNet = typeof row.network === "string" ? normalizeNetworkLabel(row.network) : null;
        return rowNet === filterNet;
    });
}
function decisionFromRows(rows) {
    if (rows.length === 0)
        return "continue";
    if (rows.some((row) => row.terms_match === false)) {
        const bad = rows.find((row) => row.terms_match === false);
        return { abort: true, reason: termsMessage(firstCode(bad?.reason_codes, "terms_mismatch")) };
    }
    if (rows.every((row) => row.terms_match === true))
        return undefined;
    if (rows.every((row) => row.terms_match === null))
        return "continue";
    if (rows.some((row) => row.terms_match === true) && !rows.some((row) => row.terms_match === false))
        return undefined;
    return "continue";
}
function selectedRequirementsProvided(selected) {
    return selected !== undefined && selected !== null && typeof selected === "object" && !Array.isArray(selected);
}
function decideSelectedRows(body, paymentRequired, selected) {
    const presignAccepts = acceptsOf(body);
    const challengeAccepts = challengeAcceptsOf(paymentRequired);
    const normalized = normalizeSelected(selected);
    let rows = [];
    if (normalized !== null) {
        const indices = challengeIndicesFor(challengeAccepts, normalized);
        const picked = new Set();
        if (indices.length > 0) {
            for (const index of indices) {
                const row = presignRowForIndex(presignAccepts, index, normalized);
                if (row)
                    picked.add(row);
            }
        }
        if (picked.size === 0)
            rows = presignRowsByFields(presignAccepts, normalized);
        else
            rows = [...picked];
    }
    else if (typeof selected.payTo === "string") {
        rows = presignRowsForPayTo(presignAccepts, selected.payTo, selected.network);
    }
    const fromRows = decisionFromRows(rows);
    if (fromRows !== "continue")
        return fromRows;
    const decided = presignAccepts.some((row) => row.terms_match === true || row.terms_match === false);
    if (decided) {
        return { abort: true, reason: termsMessage("selected_option_not_checked") };
    }
    return "continue";
}
function decide(body, paymentRequired, selected, onUnknown, onLookupError) {
    if (body.recommendation === "BLOCK") {
        return { abort: true, reason: beforePayMessage("BLOCK", firstCode(body.reason_codes, "block")) };
    }
    const accepts = acceptsOf(body);
    if (selectedRequirementsProvided(selected)) {
        const picked = decideSelectedRows(body, paymentRequired, selected);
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
export function vet402BeforePaymentHook(options = {}) {
    const onUnknown = options.onUnknown ?? "allow";
    const onLookupError = options.onLookupError ?? "allow";
    const apiBase = (options.apiBase ?? DEFAULT_API).replace(/\/$/, "");
    const apiKey = options.apiKey !== undefined && typeof options.apiKey === "string" && options.apiKey.trim() !== ""
        ? options.apiKey.trim()
        : undefined;
    const fetchImpl = options.fetch ?? globalThis.fetch;
    return async (ctx) => {
        if (options.signal?.aborted) {
            throw options.signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
        }
        const paymentRequired = ctx.paymentRequired;
        const url = resourceUrlOf(paymentRequired);
        if (url !== null && vet402SkipsResourceLookup(url, apiBase))
            return undefined;
        const presignUrl = `${apiBase}/check/presign`;
        const headers = {
            "content-type": "application/json",
            accept: "application/json",
            ...clientIdentityHeaders(),
            ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        };
        const networkRaw = ctx.selectedRequirements?.network;
        const selectedNetwork = apiKey && typeof networkRaw === "string" && networkRaw.trim() !== "" ? networkRaw.trim() : undefined;
        const payload = url === null ? { challenge: paymentRequired } : { challenge: paymentRequired, url };
        const body = selectedNetwork === undefined ? payload : { ...payload, selected_network: selectedNetwork };
        let response;
        try {
            response = await fetchImpl(presignUrl, {
                method: "POST",
                headers,
                body: JSON.stringify(body),
                signal: options.signal,
                ...(apiKey ? { redirect: "manual" } : {}),
            });
        }
        catch (error) {
            if (options.signal?.aborted)
                throw options.signal.reason ?? error;
            if (onLookupError === "refuse")
                return { abort: true, reason: beforePayMessage("unavailable", "evidence_unavailable") };
            return undefined;
        }
        if (!response.ok) {
            if (onLookupError === "refuse")
                return { abort: true, reason: beforePayMessage("unavailable", "evidence_unavailable") };
            return undefined;
        }
        let parsed;
        try {
            parsed = await response.json();
        }
        catch (error) {
            if (options.signal?.aborted)
                throw options.signal.reason ?? error;
            if (onLookupError === "refuse")
                return { abort: true, reason: beforePayMessage("unavailable", "evidence_unavailable") };
            return undefined;
        }
        if (!isObject(parsed)) {
            if (onLookupError === "refuse")
                return { abort: true, reason: beforePayMessage("unavailable", "evidence_unavailable") };
            return undefined;
        }
        return decide(parsed, paymentRequired, ctx.selectedRequirements, onUnknown, onLookupError);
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
