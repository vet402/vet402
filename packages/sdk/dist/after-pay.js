/**
 * After you paid an x402 seller from your own wallet: check the payment later and get a refund basis to send the seller.
 *
 * `vet402AfterPay` posts the transaction (or the seller's PAYMENT-RESPONSE header) to vet402's keyless
 * `POST /api/v1/after-pay`. vet402 reads the transaction on its chain and compares the chain, asset and recipient with
 * each payTo its catalog lists for that URL and method (each listing row, one per chain, and each entry of its accepts).
 * It adds vet402's own paid-request counts for that listing (delivery.counts_scope says whether they are from the paid chain
 * alone or from any chain), and returns an English summary
 * the payer can send the seller. It never signs, never pays and needs no API key.
 *
 * Credential-like query parameters are removed from `url` before it leaves the process (same rule as the guard).
 */
import { clientIdentityHeaders } from "./user-agent.js";
import { urlForVet402Lookup } from "./vet402-resource-check.js";
const DEFAULT_API = "https://vet402.com/api/v1";
const DEFAULT_TIMEOUT_MS = 20_000;
export class Vet402AfterPayError extends Error {
    status;
    code;
    constructor(code, status, message) {
        super(message);
        this.name = "Vet402AfterPayError";
        this.code = code;
        this.status = status;
    }
}
function apiRoot(base) {
    const raw = base ?? (typeof process !== "undefined" ? process.env?.VET402_API_URL : undefined) ?? DEFAULT_API;
    const trimmed = raw.replace(/\/$/, "");
    return trimmed.endsWith("/api/v1") ? trimmed : `${trimmed.replace(/\/api\/v1$/, "")}/api/v1`;
}
const SAFE_CODE_RE = /^[a-z0-9_]{1,64}$/;
export async function vet402AfterPay(input, options = {}) {
    const body = {};
    if (typeof input.paymentResponse === "string") {
        body.paymentResponse = input.paymentResponse;
    }
    else {
        body.network = input.network;
        body.transaction = input.transaction;
    }
    if (input.payer)
        body.payer = input.payer;
    if (input.url) {
        const cleaned = urlForVet402Lookup(input.url);
        if (!cleaned)
            throw new Vet402AfterPayError("invalid_url", null, "url must be the absolute https URL you paid.");
        body.url = cleaned;
    }
    if (input.method)
        body.method = input.method.toUpperCase();
    const doFetch = options.fetch ?? fetch;
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(new Error("vet402_after_pay_timeout")), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const onAbort = () => timeout.abort(options.signal?.reason);
    options.signal?.addEventListener("abort", onAbort, { once: true });
    let response;
    try {
        response = await doFetch(`${apiRoot(options.apiBase)}/after-pay`, {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json", ...clientIdentityHeaders() },
            body: JSON.stringify(body),
            signal: timeout.signal,
        });
    }
    catch {
        throw new Vet402AfterPayError("unreachable", null, "vet402 could not be reached for the after-pay check.");
    }
    finally {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
    }
    let json = null;
    try {
        json = await response.json();
    }
    catch {
        json = null;
    }
    if (!response.ok) {
        const raw = json && typeof json === "object" ? json.error : undefined;
        const code = typeof raw === "string" && SAFE_CODE_RE.test(raw) ? raw : "http_error";
        throw new Vet402AfterPayError(code, response.status, `vet402 after-pay returned HTTP ${response.status} (${code}).`);
    }
    if (!json || typeof json !== "object" || json.type !== "after_pay.v1") {
        throw new Vet402AfterPayError("invalid_response", response.status, "vet402 after-pay returned an unexpected body.");
    }
    return json;
}
async function callVet402(label, path, init, expectType, options) {
    const doFetch = options.fetch ?? fetch;
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(new Error("vet402_after_pay_timeout")), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const onAbort = () => timeout.abort(options.signal?.reason);
    options.signal?.addEventListener("abort", onAbort, { once: true });
    let response;
    try {
        response = await doFetch(`${apiRoot(options.apiBase)}${path}`, {
            method: init.method,
            headers: {
                accept: "application/json",
                ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
                ...clientIdentityHeaders(),
            },
            body: init.body,
            signal: timeout.signal,
        });
    }
    catch {
        throw new Vet402AfterPayError("unreachable", null, `vet402 could not be reached for the ${label}.`);
    }
    finally {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
    }
    let json = null;
    try {
        json = await response.json();
    }
    catch {
        json = null;
    }
    if (!response.ok) {
        const raw = json && typeof json === "object" ? json.error : undefined;
        const code = typeof raw === "string" && SAFE_CODE_RE.test(raw) ? raw : "http_error";
        throw new Vet402AfterPayError(code, response.status, `vet402 ${label} returned HTTP ${response.status} (${code}).`);
    }
    if (!json || typeof json !== "object" || json.type !== expectType) {
        throw new Vet402AfterPayError("invalid_response", response.status, `vet402 ${label} returned an unexpected body.`);
    }
    return json;
}
/**
 * The payments from your wallet that vet402's index holds for one UTC month (GET /api/v1/after-pay/wallet), with
 * delivered / not_delivered / undetermined counts. A payment is undetermined unless vet402 made it itself and saw the response.
 * Keyless. Never signs, never pays.
 */
export async function vet402AfterPayWallet(input, options = {}) {
    const qs = new URLSearchParams({ wallet: input.wallet });
    if (input.network)
        qs.set("network", input.network);
    if (input.month)
        qs.set("month", input.month);
    if (input.limit !== undefined)
        qs.set("limit", String(input.limit));
    return (await callVet402("after-pay wallet report", `/after-pay/wallet?${qs.toString()}`, { method: "GET" }, "wallet_month.v1", options));
}
/**
 * The refund basis for one payment (POST /api/v1/after-pay/refund-basis): the transaction, recipient, URL, this payment's verdict,
 * evidence URLs and an English statement for the seller. Same input as vet402AfterPay. vet402 does not refund anything.
 */
export async function vet402RefundBasis(input, options = {}) {
    const body = {};
    if (typeof input.paymentResponse === "string") {
        body.paymentResponse = input.paymentResponse;
    }
    else {
        body.network = input.network;
        body.transaction = input.transaction;
    }
    if (input.payer)
        body.payer = input.payer;
    if (input.url) {
        const cleaned = urlForVet402Lookup(input.url);
        if (!cleaned)
            throw new Vet402AfterPayError("invalid_url", null, "url must be the absolute https URL you paid.");
        body.url = cleaned;
    }
    if (input.method)
        body.method = input.method.toUpperCase();
    return (await callVet402("refund basis", "/after-pay/refund-basis", { method: "POST", body: JSON.stringify(body) }, "refund_basis.v1", options));
}
