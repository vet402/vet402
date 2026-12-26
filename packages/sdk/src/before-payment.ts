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
import {
  normalizeAccept,
  sameAddress,
  SOLANA_MAINNET_NETWORK,
  TERMS_BASE_NETWORK,
  type TermsAccept,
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

function challengeAcceptsOf(paymentRequired: unknown): unknown[] {
  if (!isObject(paymentRequired)) return [];
  return Array.isArray(paymentRequired.accepts) ? paymentRequired.accepts : [];
}

function normalizeNetworkLabel(network: string): string {
  if (network === "base") return TERMS_BASE_NETWORK;
  if (network === "base-sepolia") return "eip155:84532";
  if (network === "solana") return SOLANA_MAINNET_NETWORK;
  return network;
}

function evmHex(value: string): boolean {
  return /^0x[a-fA-F0-9]+$/i.test(value);
}

function addressEqual(a: string, b: string): boolean {
  if (evmHex(a) && evmHex(b)) return sameAddress(a, b);
  return a === b;
}

function acceptsEqual(a: TermsAccept, b: TermsAccept): boolean {
  if (a.scheme !== b.scheme) return false;
  if (normalizeNetworkLabel(a.network) !== normalizeNetworkLabel(b.network)) return false;
  if (!addressEqual(a.asset, b.asset)) return false;
  if (a.amount !== b.amount) return false;
  if (!addressEqual(a.payTo, b.payTo)) return false;
  return true;
}

function selectedToRaw(selected: Vet402BeforePaymentSelectedRequirements): Record<string, unknown> {
  const raw: Record<string, unknown> = {};
  if (typeof selected.scheme === "string") raw.scheme = selected.scheme;
  if (typeof selected.network === "string") raw.network = selected.network;
  if (typeof selected.asset === "string") raw.asset = selected.asset;
  if (typeof selected.amount === "string") raw.amount = selected.amount;
  if (typeof selected.maxAmountRequired === "string") raw.maxAmountRequired = selected.maxAmountRequired;
  if (typeof selected.payTo === "string") raw.payTo = selected.payTo;
  return raw;
}

function normalizeSelected(selected: Vet402BeforePaymentSelectedRequirements): TermsAccept | null {
  return normalizeAccept(selectedToRaw(selected));
}

function presignRowToAccept(row: Record<string, unknown>): TermsAccept | null {
  return normalizeAccept({
    scheme: row.scheme,
    network: row.network,
    asset: row.asset,
    amount: row.amount,
    payTo: row.pay_to,
  });
}

function presignRowMatches(row: Record<string, unknown>, want: TermsAccept): boolean {
  const rowAccept = presignRowToAccept(row);
  return rowAccept !== null && acceptsEqual(rowAccept, want);
}

function presignRowsByFields(accepts: Record<string, unknown>[], want: TermsAccept): Record<string, unknown>[] {
  return accepts.filter((row) => presignRowMatches(row, want));
}

function challengeIndicesFor(challengeAccepts: unknown[], want: TermsAccept): number[] {
  const indices: number[] = [];
  challengeAccepts.forEach((raw, index) => {
    const accept = normalizeAccept(raw);
    if (accept !== null && acceptsEqual(accept, want)) indices.push(index);
  });
  return indices;
}

function presignRowForIndex(
  presignAccepts: Record<string, unknown>[],
  index: number,
  want: TermsAccept,
): Record<string, unknown> | null {
  const byIndex = presignAccepts.find((row) => typeof row.index === "number" && row.index === index);
  if (byIndex) {
    return presignRowMatches(byIndex, want) ? byIndex : (presignRowsByFields(presignAccepts, want)[0] ?? null);
  }
  const positional = presignAccepts[index];
  if (positional && presignRowMatches(positional, want)) return positional;
  return presignRowsByFields(presignAccepts, want)[0] ?? null;
}

function presignRowsForPayTo(
  presignAccepts: Record<string, unknown>[],
  payTo: string,
  network: string | null | undefined,
): Record<string, unknown>[] {
  const filterNet =
    typeof network === "string" && network.trim() !== "" ? normalizeNetworkLabel(network.trim()) : null;
  return presignAccepts.filter((row) => {
    const rowPayTo = typeof row.pay_to === "string" ? row.pay_to : null;
    if (rowPayTo === null || !addressEqual(rowPayTo, payTo)) return false;
    if (filterNet === null) return true;
    const rowNet = typeof row.network === "string" ? normalizeNetworkLabel(row.network) : null;
    return rowNet === filterNet;
  });
}

function decisionFromRows(rows: Record<string, unknown>[]): Vet402BeforePaymentDecision | undefined | "continue" {
  if (rows.length === 0) return "continue";
  if (rows.some((row) => row.terms_match === false)) {
    const bad = rows.find((row) => row.terms_match === false);
    return { abort: true, reason: termsMessage(firstCode(bad?.reason_codes, "terms_mismatch")) };
  }
  if (rows.every((row) => row.terms_match === true)) return undefined;
  if (rows.every((row) => row.terms_match === null)) return "continue";
  if (rows.some((row) => row.terms_match === true) && !rows.some((row) => row.terms_match === false)) return undefined;
  return "continue";
}

function selectedRequirementsProvided(selected: Vet402BeforePaymentSelectedRequirements | null | undefined): selected is Vet402BeforePaymentSelectedRequirements {
  return selected !== undefined && selected !== null && typeof selected === "object" && !Array.isArray(selected);
}

function decideSelectedRows(
  body: Record<string, unknown>,
  paymentRequired: unknown,
  selected: Vet402BeforePaymentSelectedRequirements,
): Vet402BeforePaymentDecision | undefined | "continue" {
  const presignAccepts = acceptsOf(body);
  const challengeAccepts = challengeAcceptsOf(paymentRequired);
  const normalized = normalizeSelected(selected);

  let rows: Record<string, unknown>[] = [];
  if (normalized !== null) {
    const indices = challengeIndicesFor(challengeAccepts, normalized);
    const picked = new Set<Record<string, unknown>>();
    if (indices.length > 0) {
      for (const index of indices) {
        const row = presignRowForIndex(presignAccepts, index, normalized);
        if (row) picked.add(row);
      }
    }
    if (picked.size === 0) rows = presignRowsByFields(presignAccepts, normalized);
    else rows = [...picked];
  } else if (typeof selected.payTo === "string") {
    rows = presignRowsForPayTo(presignAccepts, selected.payTo, selected.network);
  }

  const fromRows = decisionFromRows(rows);
  if (fromRows !== "continue") return fromRows;

  const decided = presignAccepts.some((row) => row.terms_match === true || row.terms_match === false);
  if (decided) {
    return { abort: true, reason: termsMessage("selected_option_not_checked") };
  }
  return "continue";
}

function decide(
  body: Record<string, unknown>,
  paymentRequired: unknown,
  selected: Vet402BeforePaymentSelectedRequirements | null | undefined,
  onUnknown: Vet402PaymentPolicy,
  onLookupError: Vet402PaymentPolicy,
): Vet402BeforePaymentDecision | undefined {
  if (body.recommendation === "BLOCK") {
    return { abort: true, reason: beforePayMessage("BLOCK", firstCode(body.reason_codes, "block")) };
  }
  const accepts = acceptsOf(body);
  if (selectedRequirementsProvided(selected)) {
    const picked = decideSelectedRows(body, paymentRequired, selected);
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
    const presignUrl = `${apiBase}/check/presign`;
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json",
      ...clientIdentityHeaders(),
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    };
    const networkRaw = ctx.selectedRequirements?.network;
    const selectedNetwork =
      apiKey && typeof networkRaw === "string" && networkRaw.trim() !== "" ? networkRaw.trim() : undefined;
    const payload =
      url === null ? { challenge: paymentRequired } : { challenge: paymentRequired, url };
    const body =
      selectedNetwork === undefined ? payload : { ...payload, selected_network: selectedNetwork };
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
    return decide(parsed, paymentRequired, ctx.selectedRequirements, onUnknown, onLookupError);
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
