/**
 * A payment hook for clients that can ask vet402 before the wallet signs.
 *
 * `vet402BeforePaymentHook` returns the function those clients call with the 402 they already
 * parsed. `vet402OnPaymentRequested` returns false when the same check says not to sign.
 * Both post the 402 to `/api/v1/check/presign`. BLOCK, and a selected accept whose terms do not
 * match, abort. A URL vet402 does not list follows `onUnknown`. A read that fails follows
 * `onLookupError`. WARN is left alone. Nothing here is imported from another payment package,
 * and nothing is signed.
 */
import { beforePayMessage, BEFORE_PAY_MESSAGE_MAX } from "./before-pay.js";
import { vet402SkipsResourceLookup } from "./vet402-resource-check.js";
import { clientIdentityHeaders } from "./user-agent.js";

const DEFAULT_API = "https://vet402.com/api/v1";
const SAFE_CODE_RE = /^[a-z0-9_]{1,64}$/;

export type Vet402PaymentPolicy = "allow" | "refuse";

export type Vet402BeforePaymentHookOptions = {
  /** "allow" (default): a URL vet402 does not list does not stop the signature. "refuse": it does. */
  onUnknown?: Vet402PaymentPolicy;
  /** "allow" (default): a vet402 read that fails does not stop the signature. "refuse": it does. */
  onLookupError?: Vet402PaymentPolicy;
  apiBase?: string;
  fetch?: typeof fetch;
  /** Stops the presign read. When it fires, the hook throws the signal's reason. */
  signal?: AbortSignal;
};

export type Vet402BeforePaymentContext = {
  paymentRequired?: unknown;
  selectedRequirements?: { payTo?: string | null } | null;
};

export type Vet402BeforePaymentDecision = { abort: true; reason: string };

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function safeCode(code: unknown, fallback: string): string {
  return typeof code === "string" && SAFE_CODE_RE.test(code) ? code : fallback;
}

function firstCode(value: unknown, fallback: string): string {
  const list = Array.isArray(value) ? value : [];
  return safeCode(list.find((item) => typeof item === "string"), fallback);
}

function clip(message: string): string {
  return message.length <= BEFORE_PAY_MESSAGE_MAX ? message : message.slice(0, BEFORE_PAY_MESSAGE_MAX);
}

function termsMessage(code: string): string {
  return clip(`vet402 says the payment terms do not match (${code}). See https://vet402.com/x402/check-a-seller`);
}

function unknownMessage(code: string): string {
  return clip(`vet402 has no record for this URL (${code}). See https://vet402.com/x402/check-a-seller`);
}

function resourceUrlOf(paymentRequired: unknown): string | null {
  if (!isObject(paymentRequired)) return null;
  const resource = paymentRequired.resource;
  if (typeof resource === "string") return resource;
  if (isObject(resource) && typeof resource.url === "string") return resource.url;
  return null;
}

function acceptsOf(body: Record<string, unknown>): Record<string, unknown>[] {
  return Array.isArray(body.accepts) ? body.accepts.filter(isObject) : [];
}

function rowFor(accepts: Record<string, unknown>[], payTo: string | null | undefined): Record<string, unknown> | null {
  if (!payTo) return null;
  const want = payTo.toLowerCase();
  return (
    accepts.find((row) => {
      const payee = row.pay_to;
      if (typeof payee !== "string") return false;
      return payee === payTo || (want.startsWith("0x") && payee.toLowerCase() === want);
    }) ?? null
  );
}

function decide(
  body: Record<string, unknown>,
  payTo: string | null | undefined,
  onUnknown: Vet402PaymentPolicy,
  onLookupError: Vet402PaymentPolicy,
): Vet402BeforePaymentDecision | undefined {
  if (body.recommendation === "BLOCK") {
    return { abort: true, reason: beforePayMessage("BLOCK", firstCode(body.reason_codes, "block")) };
  }
  const accepts = acceptsOf(body);
  const selected = rowFor(accepts, payTo);
  if (selected?.terms_match === false) {
    return { abort: true, reason: termsMessage(firstCode(selected.reason_codes, "terms_mismatch")) };
  }
  if (!payTo && accepts.length > 0 && !accepts.some((row) => row.terms_match === true) && accepts.some((row) => row.terms_match === false)) {
    const mismatched = accepts.find((row) => row.terms_match === false);
    return { abort: true, reason: termsMessage(firstCode(mismatched?.reason_codes, "terms_mismatch")) };
  }
  if (body.not_in_catalog === true) {
    if (onUnknown === "refuse") return { abort: true, reason: unknownMessage(firstCode(body.reason_codes, "resource_uncatalogued")) };
    return undefined;
  }
  if (body.recommendation === "ALLOW" || body.recommendation === "WARN") return undefined;
  if (onLookupError === "refuse") return { abort: true, reason: beforePayMessage("unavailable", firstCode(body.reason_codes, "evidence_unavailable")) };
  return undefined;
}

export function vet402BeforePaymentHook(
  options: Vet402BeforePaymentHookOptions = {},
): (ctx: Vet402BeforePaymentContext) => Promise<Vet402BeforePaymentDecision | undefined> {
  const onUnknown = options.onUnknown ?? "allow";
  const onLookupError = options.onLookupError ?? "allow";
  const apiBase = (options.apiBase ?? DEFAULT_API).replace(/\/$/, "");
  const fetchImpl = options.fetch ?? globalThis.fetch;
  return async (ctx) => {
    if (options.signal?.aborted) {
      throw options.signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
    }
    const paymentRequired = ctx.paymentRequired;
    const url = resourceUrlOf(paymentRequired);
    if (url !== null && vet402SkipsResourceLookup(url, apiBase)) return undefined;
    let response: Response;
    try {
      response = await fetchImpl(`${apiBase}/check/presign`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", ...clientIdentityHeaders() },
        body: JSON.stringify(url === null ? { challenge: paymentRequired } : { challenge: paymentRequired, url }),
        signal: options.signal,
      });
    } catch (error) {
      if (options.signal?.aborted) throw options.signal.reason ?? error;
      if (onLookupError === "refuse") return { abort: true, reason: beforePayMessage("unavailable", "evidence_unavailable") };
      return undefined;
    }
    if (!response.ok) {
      if (onLookupError === "refuse") return { abort: true, reason: beforePayMessage("unavailable", "evidence_unavailable") };
      return undefined;
    }
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch (error) {
      if (options.signal?.aborted) throw options.signal.reason ?? error;
      if (onLookupError === "refuse") return { abort: true, reason: beforePayMessage("unavailable", "evidence_unavailable") };
      return undefined;
    }
    if (!isObject(parsed)) {
      if (onLookupError === "refuse") return { abort: true, reason: beforePayMessage("unavailable", "evidence_unavailable") };
      return undefined;
    }
    return decide(parsed, ctx.selectedRequirements?.payTo, onUnknown, onLookupError);
  };
}

/** False means do not sign. True means the same check as {@link vet402BeforePaymentHook} allowed it. */
export function vet402OnPaymentRequested(
  options: Vet402BeforePaymentHookOptions = {},
): (ctx: { paymentRequired?: unknown }) => Promise<boolean> {
  const decidePayment = vet402BeforePaymentHook(options);
  return async (ctx) => {
    const decision = await decidePayment({ paymentRequired: ctx.paymentRequired });
    return decision?.abort !== true;
  };
}
