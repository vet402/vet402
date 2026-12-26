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
 * that fails follows `onLookupError`. WARN is left alone. Nothing here is imported from another
 * payment package, and nothing is signed.
 */
import { beforePayMessage, BEFORE_PAY_MESSAGE_MAX } from "./before-pay.js";
import {
  normalizeAccept,
  sameAddress,
} from "./terms-match.js";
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
  /** Sent as `Authorization: Bearer …` on the presign request only. Omitted means no header. */
  apiKey?: string;
  fetch?: typeof fetch;
  /** Stops the presign read. When it fires, the hook throws the signal's reason. */
  signal?: AbortSignal;
};

export type Vet402BeforePaymentSelectedRequirements = {
  payTo?: string | null;
  network?: string | null;
  scheme?: string | null;
  asset?: string | null;
  amount?: string | null;
  maxAmountRequired?: string | null;
};

export type Vet402BeforePaymentContext = {
  paymentRequired?: unknown;
  selectedRequirements?: Vet402BeforePaymentSelectedRequirements | null;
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

/** The same network names the SDK reads on a 402, so "base" and "eip155:8453" are one network here too. */
function canonicalNetwork(network: string): string {
  return normalizeAccept({ scheme: "", asset: "", amount: "", payTo: "", network })?.network ?? network;
}

function evmHex(value: string): boolean {
  return /^0x[a-fA-F0-9]+$/i.test(value);
}

function addressEqual(a: string, b: string): boolean {
  if (evmHex(a) && evmHex(b)) return sameAddress(a, b);
  return a === b;
}

function amountOf(raw: Record<string, unknown>): string | null {
  if (typeof raw.amount === "string") return raw.amount;
  return typeof raw.maxAmountRequired === "string" ? raw.maxAmountRequired : null;
}

/** Every field the caller named has to agree with the row. A field the caller left out is not compared. */
function rowMatchesSelected(row: Record<string, unknown>, want: Record<string, unknown>): boolean {
  if (typeof want.payTo !== "string" || typeof row.pay_to !== "string" || !addressEqual(row.pay_to, want.payTo)) return false;
  if (typeof want.scheme === "string" && row.scheme !== want.scheme) return false;
  if (typeof want.network === "string" && want.network.trim() !== "") {
    if (typeof row.network !== "string" || canonicalNetwork(row.network) !== canonicalNetwork(want.network.trim())) return false;
  }
  if (typeof want.asset === "string" && (typeof row.asset !== "string" || !addressEqual(row.asset, want.asset))) return false;
  const amount = amountOf(want);
  return amount === null || amountOf(row) === amount;
}

function decisionFromRows(rows: Record<string, unknown>[]): Vet402BeforePaymentDecision | undefined | "continue" {
  if (rows.length === 0) return "continue";
  if (rows.some((row) => row.terms_match === false)) {
    const bad = rows.find((row) => row.terms_match === false);
    return { abort: true, reason: termsMessage(firstCode(bad?.reason_codes, "terms_mismatch")) };
  }
  return rows.some((row) => row.terms_match === true) ? undefined : "continue";
}

function decideSelectedRows(
  accepts: Record<string, unknown>[],
  selected: Record<string, unknown>,
  onUnknown: Vet402PaymentPolicy,
): Vet402BeforePaymentDecision | undefined | "continue" {
  const rows = accepts.filter((row) => rowMatchesSelected(row, selected));
  const found = decisionFromRows(rows);
  if (found !== "continue") return found;
  // The chosen row is there but undecided. The caller's rule for unknown options applies to it.
  if (rows.length > 0 && onUnknown === "allow") return "continue";
  const decided = accepts.some((row) => row.terms_match === true || row.terms_match === false);
  return decided ? { abort: true, reason: termsMessage("selected_option_not_checked") } : "continue";
}

function decide(
  body: Record<string, unknown>,
  selected: Vet402BeforePaymentSelectedRequirements | null | undefined,
  onUnknown: Vet402PaymentPolicy,
  onLookupError: Vet402PaymentPolicy,
): Vet402BeforePaymentDecision | undefined {
  if (body.recommendation === "BLOCK") {
    return { abort: true, reason: beforePayMessage("BLOCK", firstCode(body.reason_codes, "block")) };
  }
  const accepts = acceptsOf(body);
  if (selected !== undefined && selected !== null) {
    const picked = decideSelectedRows(accepts, selected as Record<string, unknown>, onUnknown);
    if (picked !== "continue") return picked;
  } else if (accepts.length > 0 && !accepts.every((row) => row.terms_match === true)) {
    const decided = accepts.some((row) => row.terms_match === true || row.terms_match === false);
    if (decided) {
      const mismatched = accepts.find((row) => row.terms_match === false);
      return { abort: true, reason: termsMessage(firstCode(mismatched?.reason_codes, "terms_mismatch")) };
    }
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
  const apiKey =
    options.apiKey !== undefined && typeof options.apiKey === "string" && options.apiKey.trim() !== ""
      ? options.apiKey.trim()
      : undefined;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  return async (ctx) => {
    if (options.signal?.aborted) {
      throw options.signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
    }
    const paymentRequired = ctx.paymentRequired;
    const url = resourceUrlOf(paymentRequired);
    if (url !== null && vet402SkipsResourceLookup(url, apiBase)) return undefined;
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json",
      ...clientIdentityHeaders(),
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    };
    const networkRaw = ctx.selectedRequirements?.network;
    const selectedNetwork =
      typeof networkRaw === "string" && networkRaw.trim() !== "" ? networkRaw.trim() : undefined;
    const presignUrl =
      selectedNetwork === undefined
        ? `${apiBase}/check/presign`
        : `${apiBase}/check/presign?${new URLSearchParams({ network: selectedNetwork }).toString()}`;
    const payload =
      url === null ? { challenge: paymentRequired } : { challenge: paymentRequired, url };
    const body = payload;
    let response: Response;
    try {
      response = await fetchImpl(presignUrl, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: options.signal,
        ...(apiKey ? { redirect: "manual" as const } : {}),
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
    return decide(parsed, ctx.selectedRequirements, onUnknown, onLookupError);
  };
}

/**
 * False means do not sign. The MCP client does not say which accept it will pay, so terms allow
 * the signature only when every accept has `terms_match: true`. A mix is false.
 */
export function vet402OnPaymentRequested(
  options: Vet402BeforePaymentHookOptions = {},
): (ctx: { paymentRequired?: unknown }) => Promise<boolean> {
  const decidePayment = vet402BeforePaymentHook(options);
  return async (ctx) => {
    const decision = await decidePayment({ paymentRequired: ctx.paymentRequired });
    return decision?.abort !== true;
  };
}
