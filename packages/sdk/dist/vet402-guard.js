/**
 * Zero-code fetch guard: `VET402_GUARD=true` wraps `globalThis.fetch` with a
 * read-only vet402 check before the caller's request runs.
 */
import { checkVet402Resource, vet402GuardWouldBlock } from "./vet402-resource-check.js";
import { hostFromUrl } from "./vet402-otel.js";
export class Vet402GuardBlockedError extends Error {
    verdict;
    host;
    reasonCode;
    constructor(details) {
        super(`vet402 guard blocked: ${details.reasonCode} (${details.verdict})`);
        this.name = "Vet402GuardBlockedError";
        this.verdict = details.verdict;
        this.host = details.host;
        this.reasonCode = details.reasonCode;
    }
}
let installed = false;
let nativeFetch;
function envTruthy(name) {
    if (typeof process === "undefined")
        return false;
    const v = process.env?.[name];
    return v === "true" || v === "1";
}
function guardModeBlock() {
    if (typeof process === "undefined")
        return false;
    const mode = process.env?.VET402_GUARD_MODE;
    return mode === "block";
}
function requestMethod(input, init) {
    if (init?.method)
        return init.method;
    if (input instanceof Request)
        return input.method;
    return "GET";
}
function requestUrl(input) {
    if (typeof input === "string")
        return input;
    if (input instanceof URL)
        return input.href;
    return input.url;
}
export function isVet402GuardEnabled() {
    return envTruthy("VET402_GUARD");
}
export function installVet402Guard() {
    if (installed)
        return;
    if (!isVet402GuardEnabled())
        return;
    if (typeof globalThis.fetch !== "function")
        return;
    nativeFetch = globalThis.fetch.bind(globalThis);
    // The check calls the original fetch directly, so it never re-enters this wrapper.
    // No shared "in progress" flag: a flag would let a second request that starts while the
    // first check is pending skip the check.
    const wrapped = async (input, init) => {
        const underlying = nativeFetch;
        const url = requestUrl(input);
        const method = requestMethod(input, init);
        const check = await checkVet402Resource(url, { fetch: underlying, method });
        if (guardModeBlock() && vet402GuardWouldBlock(check)) {
            throw new Vet402GuardBlockedError({
                verdict: check.verdict,
                host: check.host || hostFromUrl(url),
                reasonCode: check.reasonCode,
            });
        }
        const response = await underlying(input, init);
        // A redirect can land on a listing the first check never saw (an unlisted alias that sends the
        // caller to a BLOCK URL). Check where the request ended up. In block mode the caller never sees
        // that answer, so an unpaid 402 from a BLOCK listing is never signed. Record mode only records.
        if (response.redirected && response.url && response.url !== url) {
            const landed = await checkVet402Resource(response.url, { fetch: underlying, method });
            if (guardModeBlock() && vet402GuardWouldBlock(landed)) {
                try {
                    await response.body?.cancel();
                }
                catch {
                    // The body is already gone. Nothing to release.
                }
                throw new Vet402GuardBlockedError({
                    verdict: landed.verdict,
                    host: landed.host || hostFromUrl(response.url),
                    reasonCode: landed.reasonCode,
                });
            }
        }
        return response;
    };
    globalThis.fetch = wrapped;
    installed = true;
}
export function maybeInstallVet402GuardFromEnv() {
    installVet402Guard();
}
/** @internal Resets module state for unit tests only. */
export function __vet402GuardTestReset() {
    if (nativeFetch !== undefined)
        globalThis.fetch = nativeFetch;
    installed = false;
    nativeFetch = undefined;
}
