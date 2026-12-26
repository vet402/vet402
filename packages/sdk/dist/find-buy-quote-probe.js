import { CHAIN_PROFILES } from "./chain-profile.js";
import { readPaidAnswer } from "./paid-answer.js";
import { canonicalListingNetwork } from "./terms-match.js";
import { MAX_CHALLENGE_BODY_BYTES, readChallengeHeader } from "./seller-request.js";
const BASE = CHAIN_PROFILES.base;
function isObject(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}
function parseAccept(row) {
    if (!isObject(row))
        return null;
    const payTo = row.payTo ?? row.pay_to;
    const amount = row.amount ?? row.maxAmountRequired;
    const network = row.network;
    const asset = row.asset;
    if (typeof payTo !== "string" || typeof amount !== "string" || !/^[0-9]+$/.test(amount))
        return null;
    if (typeof network !== "string" || typeof asset !== "string")
        return null;
    const extra = isObject(row.extra) ? row.extra : undefined;
    return { scheme: String(row.scheme ?? "exact"), network, amount, asset, payTo, ...(extra === undefined ? {} : { extra }) };
}
function selectBaseUsdc(accepts) {
    let fallback = null;
    for (const row of accepts) {
        const a = parseAccept(row);
        if (!a)
            continue;
        const network = canonicalListingNetwork(a.network);
        const onBase = network === BASE.network && a.asset.toLowerCase() === BASE.asset.toLowerCase();
        if (!onBase)
            continue;
        const picked = { ...a, network };
        if (a.scheme === "exact")
            return picked;
        if (fallback === null)
            fallback = picked;
    }
    return fallback;
}
function decodeChallenge(raw) {
    try {
        const json = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(raw), (c) => c.charCodeAt(0))));
        const accepts = json.accepts;
        if (!Array.isArray(accepts) || accepts.length === 0)
            return null;
        const accept = selectBaseUsdc(accepts);
        if (!accept)
            return null;
        return { accept };
    }
    catch {
        return null;
    }
}
/** One unsigned GET to read Base USDC 402 terms. No payment headers are sent. */
export async function probeSellerQuote402(url, fetchFn, timeoutMs = 5000) {
    let host;
    try {
        host = new URL(url);
    }
    catch {
        return { ok: false, reason: "unreadable" };
    }
    try {
        const response = await fetchFn(url, {
            method: "GET",
            redirect: "error",
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (response.status >= 200 && response.status < 300) {
            const capped = await readPaidAnswer(response, {
                maxBytes: MAX_CHALLENGE_BODY_BYTES,
                timeoutMs,
            });
            if (capped.reading !== "complete" && capped.reading !== "empty") {
                const body = await capped.response.text().catch(() => "");
                const contentType = capped.response.headers.get("content-type");
                return {
                    ok: false,
                    reason: "unreadable",
                    probeFreeSnapshot: {
                        status: response.status,
                        body,
                        ...(contentType === null || contentType === "" ? {} : { contentType }),
                    },
                };
            }
            const body = await capped.response.text().catch(() => "");
            const contentType = capped.response.headers.get("content-type");
            return {
                ok: false,
                reason: "no_payment",
                probeFreeSnapshot: {
                    status: response.status,
                    body,
                    ...(contentType === null || contentType === "" ? {} : { contentType }),
                },
            };
        }
        const raw = await readChallengeHeader(response, timeoutMs);
        if (!raw)
            return { ok: false, reason: "unreadable" };
        const decoded = decodeChallenge(raw);
        if (!decoded)
            return { ok: false, reason: "unsupported" };
        return { ok: true, accept: decoded.accept };
    }
    catch {
        return { ok: false, reason: "unreadable" };
    }
}
