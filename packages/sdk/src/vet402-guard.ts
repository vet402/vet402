/**
 * Zero-code fetch guard: `VET402_GUARD=true` wraps `globalThis.fetch` with a
 * read-only vet402 check before the caller's request runs.
 */
import { checkVet402Resource, vet402GuardWouldBlock } from "./vet402-resource-check.js";
import { hostFromUrl } from "./vet402-otel.js";

export class Vet402GuardBlockedError extends Error {
  readonly verdict: string;
  readonly host: string;
  readonly reasonCode: string;

  constructor(details: { verdict: string; host: string; reasonCode: string }) {
    super(`vet402 guard blocked: ${details.reasonCode} (${details.verdict})`);
    this.name = "Vet402GuardBlockedError";
    this.verdict = details.verdict;
    this.host = details.host;
    this.reasonCode = details.reasonCode;
  }
}

let installed = false;
let nativeFetch: typeof fetch | undefined;

function envTruthy(name: string): boolean {
  if (typeof process === "undefined") return false;
  const v = process.env?.[name];
  return v === "true" || v === "1";
}

function guardModeBlock(): boolean {
  if (typeof process === "undefined") return false;
  const mode = process.env?.VET402_GUARD_MODE;
  return mode === "block";
}

function requestMethod(input: RequestInfo | URL, init?: RequestInit): string {
  if (init?.method) return init.method;
  if (input instanceof Request) return input.method;
  return "GET";
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

export function isVet402GuardEnabled(): boolean {
  return envTruthy("VET402_GUARD");
}

export function installVet402Guard(): void {
  if (installed) return;
  if (!isVet402GuardEnabled()) return;
  if (typeof globalThis.fetch !== "function") return;

  nativeFetch = globalThis.fetch.bind(globalThis);

  // The check calls the original fetch directly, so it never re-enters this wrapper.
  // No shared "in progress" flag: a flag would let a second request that starts while the
  // first check is pending skip the check.
  const wrapped: typeof fetch = async (input, init) => {
    const underlying = nativeFetch!;
    const url = requestUrl(input);
    const check = await checkVet402Resource(url, {
      fetch: underlying,
      method: requestMethod(input, init),
    });
    if (guardModeBlock() && vet402GuardWouldBlock(check)) {
      throw new Vet402GuardBlockedError({
        verdict: check.verdict,
        host: check.host || hostFromUrl(url),
        reasonCode: check.reasonCode,
      });
    }
    return underlying(input, init);
  };

  globalThis.fetch = wrapped;
  installed = true;
}

export function maybeInstallVet402GuardFromEnv(): void {
  installVet402Guard();
}

/** @internal Resets module state for unit tests only. */
export function __vet402GuardTestReset(): void {
  if (nativeFetch !== undefined) globalThis.fetch = nativeFetch;
  installed = false;
  nativeFetch = undefined;
}