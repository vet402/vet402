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
 * that fails follows `onLookupError`, and a 402 whose terms vet402 cannot read is not signed. Both hooks look up the URL written in the 402. A 402 without a
 * URL that vet402 can look up (none, unreadable, http, local, or vet402's own API) follows `onUnknown`.
 * `vet402BeforeSign` (before-sign.ts) looks up the URL the caller called. WARN is left alone. Nothing here is imported from another
 * payment package, and nothing is signed.
 */
import { beforePayMessage, BEFORE_PAY_MESSAGE_MAX } from "./before-pay.js";
import {
  canonicalListingNetwork,
  sameAddress,
} from "./terms-match.js";
import { vet402SkipsResourceLookup } from "./vet402-resource-check.js";
import { isUnboughtListing, unboughtGate, type UnboughtGate, type UnboughtSellers } from "./unbought-sellers.js";
import { clientIdentityHeaders } from "./user-agent.js";

const DEFAULT_API = "https://vet402.com/api/v1";
const SAFE_CODE_RE = /^[a-z0-9_]{1,64}$/;

export type Vet402PaymentPolicy = "allow" | "refuse";

export type Vet402BeforePaymentHookOptions = {
  /** "allow" (default): a URL vet402 does not list or cannot look up does not stop the signature. "refuse": it does. */
  onUnknown?: Vet402PaymentPolicy;
  /** "allow" (default): a vet402 read that fails does not stop the signature. "refuse": it does. */
  onLookupError?: Vet402PaymentPolicy;
  /**
   * A limit for payments that vet402's record does not confirm. Set it on one hook of a client. With it, a listed seller
   * that vet402 has not bought from yet can be paid inside the limit, and unlisted URLs and failed reads count toward it.
   */
  unboughtSellers?: UnboughtSellers;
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

type OptionField = { kind: "missing" } | { kind: "value"; value: string } | { kind: "unreadable" };

type ParsedOption = {
  scheme: OptionField;
  network: OptionField;
  asset: OptionField;
  amount: OptionField;
  payTo: OptionField;
};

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

/** x402 v1 names the URL on each accept. The first https one, which is the one presign reads. */
function acceptResourceUrlOf(paymentRequired: unknown): string | null {
  if (!isObject(paymentRequired)) return null;
  for (const row of acceptsOf(paymentRequired)) {
    if (typeof row.resource === "string" && URL.canParse(row.resource) && new URL(row.resource).protocol === "https:") {
      return row.resource;
    }
  }
  return null;
}

/** vet402 lists https URLs of at most 2048 characters, without a user name or password. */
export function isListableUrl(url: string): boolean {
  if (url.length > 2048 || !URL.canParse(url)) return false;
  const u = new URL(url);
  return u.protocol === "https:" && u.username === "" && u.password === "";
}

function acceptsOf(body: Record<string, unknown>): Record<string, unknown>[] {
  return Array.isArray(body.accepts) ? body.accepts.filter(isObject) : [];
}

function evmHex(value: string): boolean {
  return /^0x[a-fA-F0-9]+$/i.test(value);
}

function addressEqual(a: string, b: string): boolean {
  if (evmHex(a) && evmHex(b)) return sameAddress(a, b);
  return a === b;
}

function readStringField(raw: Record<string, unknown>, ...keys: string[]): OptionField {
  for (const key of keys) {
    if (!Object.hasOwn(raw, key)) continue;
    const v = raw[key];
    if (v === null || v === undefined) return { kind: "missing" };
    if (typeof v !== "string") return { kind: "unreadable" };
    return { kind: "value", value: v };
  }
  return { kind: "missing" };
}

/** Normalize a presign row or the caller's selection to comparable payment fields. */
function optionOf(raw: unknown): ParsedOption | "unreadable" {
  if (!isObject(raw)) return "unreadable";
  const payTo = readStringField(raw, "payTo", "pay_to");
  const scheme = readStringField(raw, "scheme");
  let network = readStringField(raw, "network");
  if (network.kind === "value") {
    const trimmed = network.value.trim();
    network = trimmed === "" ? { kind: "missing" } : { kind: "value", value: canonicalListingNetwork(trimmed) };
  }
  const asset = readStringField(raw, "asset");
  let amount = readStringField(raw, "amount");
  if (amount.kind === "missing") amount = readStringField(raw, "maxAmountRequired");
  return { scheme, network, asset, amount, payTo };
}

function selectionHasUnreadable(want: ParsedOption): boolean {
  return [want.scheme, want.network, want.asset, want.amount, want.payTo].some((f) => f.kind === "unreadable");
}

function compareNamedField(want: OptionField, row: OptionField, addresses: boolean): boolean {
  if (want.kind === "missing") return true;
  if (want.kind === "unreadable" || row.kind === "unreadable" || row.kind === "missing") return false;
  if (addresses) return addressEqual(want.value, row.value);
  return want.value === row.value;
}

function optionsMatch(want: ParsedOption, row: ParsedOption): boolean {
  if (selectionHasUnreadable(want)) return false;
  if (want.payTo.kind !== "value" || row.payTo.kind !== "value") return false;
  if (!addressEqual(want.payTo.value, row.payTo.value)) return false;
  if (!compareNamedField(want.scheme, row.scheme, false)) return false;
  if (!compareNamedField(want.network, row.network, false)) return false;
  if (!compareNamedField(want.asset, row.asset, true)) return false;
  return compareNamedField(want.amount, row.amount, false);
}

function decisionFromRows(rows: Record<string, unknown>[]): Vet402BeforePaymentDecision | undefined | "continue" {
  if (rows.length === 0) return "continue";
  if (rows.some((row) => row.terms_match === false)) {
    const bad = rows.find((row) => row.terms_match === false);
    return { abort: true, reason: termsMessage(firstCode(bad?.reason_codes, "terms_mismatch")) };
  }
  return rows.every((row) => row.terms_match === true) ? undefined : "continue";
}

/** The answered rows of the option being paid: all of them while the client has not said which one it pays. */
function rowsToPay(accepts: Record<string, unknown>[], selected: unknown): Record<string, unknown>[] {
  if (!isObject(selected)) return accepts;
  const want = optionOf(selected);
  if (want === "unreadable") return [];
  return accepts.filter((row) => {
    const parsed = optionOf(row);
    return parsed !== "unreadable" && optionsMatch(want, parsed);
  });
}

function decideSelectedRows(
  accepts: Record<string, unknown>[],
  selected: unknown,
  onUnknown: Vet402PaymentPolicy,
): Vet402BeforePaymentDecision | undefined | "continue" {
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
  if (found !== "continue") return found;
  if (rows.length > 0 && onUnknown === "allow") return "continue";
  const decided = accepts.some((row) => row.terms_match === true || row.terms_match === false);
  return decided ? { abort: true, reason: termsMessage("selected_option_not_checked") } : "continue";
}

function blocked(body: Record<string, unknown>): Vet402BeforePaymentDecision {
  return { abort: true, reason: beforePayMessage("BLOCK", firstCode(body.reason_codes, "block")) };
}

function decide(
  body: Record<string, unknown>,
  selected: Vet402BeforePaymentSelectedRequirements | null | undefined,
  onUnknown: Vet402PaymentPolicy,
  onLookupError: Vet402PaymentPolicy,
): Vet402BeforePaymentDecision | undefined {
  if (body.recommendation === "BLOCK") return blocked(body);
  const accepts = acceptsOf(body);
  if (selected !== undefined && selected !== null) {
    const picked = decideSelectedRows(accepts, selected, onUnknown);
    if (picked !== "continue") return picked;
  } else if (accepts.length > 0 && !accepts.every((row) => row.terms_match === true)) {
    const decided = accepts.some((row) => row.terms_match === true || row.terms_match === false);
    if (decided) {
      const mismatched = accepts.find((row) => row.terms_match === false);
      return { abort: true, reason: termsMessage(firstCode(mismatched?.reason_codes, "terms_mismatch")) };
    }
  }
  if (body.network_unmatched === true) {
    if (onUnknown === "refuse") return { abort: true, reason: unknownMessage(firstCode(body.reason_codes, "network_unmatched")) };
    return undefined;
  }
  if (body.not_in_catalog === true) {
    if (onUnknown === "refuse") return { abort: true, reason: unknownMessage(firstCode(body.reason_codes, "resource_uncatalogued")) };
    return undefined;
  }
  if (body.recommendation === "ALLOW" || body.recommendation === "WARN") return undefined;
  if (onLookupError === "refuse") return { abort: true, reason: beforePayMessage("unavailable", firstCode(body.reason_codes, "evidence_unavailable")) };
  return undefined;
}

export type PresignSettings = {
  onUnknown: Vet402PaymentPolicy;
  onLookupError: Vet402PaymentPolicy;
  apiBase: string;
  apiKey: string | undefined;
  fetchImpl: typeof fetch;
  signal: AbortSignal | undefined;
  unbought: UnboughtGate | null;
};

export function presignSettings(options: Vet402BeforePaymentHookOptions): PresignSettings {
  return {
    onUnknown: options.onUnknown ?? "allow",
    onLookupError: options.onLookupError ?? "allow",
    apiBase: (options.apiBase ?? DEFAULT_API).replace(/\/$/, ""),
    apiKey:
      options.apiKey !== undefined && typeof options.apiKey === "string" && options.apiKey.trim() !== ""
        ? options.apiKey.trim()
        : undefined,
    fetchImpl: options.fetch ?? globalThis.fetch,
    signal: options.signal,
    unbought: unboughtGate(options.unboughtSellers),
  };
}

export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
}

/** What a URL that is not looked up means for the signature. */
export function notLookedUp(settings: PresignSettings, code: string): Vet402BeforePaymentDecision | undefined {
  return settings.onUnknown === "refuse" ? { abort: true, reason: unknownMessage(code) } : undefined;
}

export type PresignOutcome = {
  decision: Vet402BeforePaymentDecision | undefined;
  /** vet402 answered that it has no listing for the URL (or for the URL on this network). */
  unlisted: boolean;
  /** vet402 has a record of the URL, and the selected accept matches it. */
  termsMatched: boolean;
  /** The payment passed because the record confirms it. Any other payment that passes counts toward `unboughtSellers`. */
  confirmed: boolean;
};

/** The last step of a hook, when everything else is decided: one call, one payment, one reservation. */
export async function withinUnboughtLimit(
  settings: PresignSettings,
  ctx: Vet402BeforePaymentContext,
  outcome: Pick<PresignOutcome, "decision" | "confirmed">,
): Promise<Vet402BeforePaymentDecision | undefined> {
  if (settings.unbought === null || outcome.decision !== undefined || outcome.confirmed) return outcome.decision;
  return settings.unbought(ctx.paymentRequired, ctx.selectedRequirements);
}

/** The limits of POST /check/presign: accepts in one 402, and bytes in one body (some are left for the URL). */
const MAX_PRESIGN_ACCEPTS = 32;
const MAX_CHALLENGE_BYTES = 48 * 1024;
const TERM_FIELDS = ["scheme", "network", "asset", "amount", "maxAmountRequired", "payTo"] as const;

export function fitsPresign(challenge: unknown): boolean {
  if (!isObject(challenge)) return true;
  if (Array.isArray(challenge.accepts) && challenge.accepts.length > MAX_PRESIGN_ACCEPTS) return false;
  try {
    return new TextEncoder().encode(JSON.stringify(challenge)).byteLength <= MAX_CHALLENGE_BYTES;
  } catch {
    return false;
  }
}

/** The payment terms alone: of the accept the client selected, or of every accept when it did not say which one it pays. */
export function termsOf(paymentRequired: unknown, selected: unknown): unknown {
  if (!isObject(paymentRequired) || !Array.isArray(paymentRequired.accepts)) return paymentRequired;
  const one = isObject(selected) && (Object.hasOwn(selected, "amount") || Object.hasOwn(selected, "maxAmountRequired"));
  const rows: unknown[] = one ? [selected] : paymentRequired.accepts;
  return {
    x402Version: paymentRequired.x402Version,
    accepts: rows.map((row) =>
      isObject(row) ? Object.fromEntries(TERM_FIELDS.filter((f) => Object.hasOwn(row, f)).map((f) => [f, row[f]])) : row,
    ),
  };
}

export function termsTooLarge(): Vet402BeforePaymentDecision {
  return { abort: true, reason: clip("The payment terms in this 402 are too large to check (payment_terms_too_large)") };
}

/**
 * The reason codes that can stand next to `l0_fail` and are no BLOCK reason themselves: facts, and WARN reasons.
 * vet402's table is at https://vet402.com/docs/api#reason-codes. A code that is not here counts as a BLOCK reason.
 */
const NOT_A_BLOCK_REASON: ReadonlySet<unknown> = new Set([
  "l1_delivered", "l1_not_attempted", "l1_stale", "l1_inconclusive", "l1_never_delivered", "l1_latest_failed",
  "l1_empty_2xx_settlement_unknown", "l1_paid_result_unseen", "l1_not_counted_vet402_side", "l1_not_counted_held",
  "l1_not_counted_no_charge", "l1_not_counted_unproven", "l1_not_counted_unconfirmed", "l1_waived_by_operator",
  "seller_refunded_failures", "l2_conform", "l2_conform_no_required_keys", "l2_conform_binary_media", "l2_undeclared",
  "l2_not_checked", "l2_example_mismatch", "l2_mismatch_unexplained", "offer_drifting", "payto_changed_unverified", "payto_changed_declared", "network_not_delivered",
  "dialect_mismatch", "data_thin",
]);

/**
 * Whether a BLOCK of one chain's listing counts for a payment on another chain. `l0_fail` compares the 402 with the
 * listing of its own chain, and a seller that moved to another chain has it on the old listing. So a BLOCK whose only
 * BLOCK reason is `l0_fail` does not count. Any other BLOCK does, also one without reasons.
 */
function blocksOtherChains(body: Record<string, unknown>): boolean {
  if (body.recommendation !== "BLOCK") return false;
  const codes: unknown[] = Array.isArray(body.reason_codes) ? body.reason_codes : [];
  return !codes.includes("l0_fail") || codes.some((code) => code !== "l0_fail" && !NOT_A_BLOCK_REASON.has(code));
}

/** Asks for the record of a URL alone. No word of the 402 is in it. */
const NO_TERMS = { x402Version: 2, accepts: [{}] };

type PresignAnswer = { body: Record<string, unknown> } | { body: null; error: unknown };

async function askPresign(
  settings: PresignSettings,
  challenge: unknown,
  url: string | null,
  selectedNetwork: string | undefined,
): Promise<PresignAnswer> {
  const { apiBase, apiKey, fetchImpl, signal } = settings;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json",
    ...clientIdentityHeaders(),
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
  };
  const presignUrl =
    selectedNetwork === undefined
      ? `${apiBase}/check/presign`
      : `${apiBase}/check/presign?${new URLSearchParams({ network: selectedNetwork }).toString()}`;
  try {
    const response = await fetchImpl(presignUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(url === null ? { challenge } : { challenge, url }),
      signal,
      ...(apiKey ? { redirect: "manual" as const } : {}),
    });
    const parsed: unknown = await response.json().catch((error: unknown) => {
      if (signal?.aborted) throw error;
      return null;
    });
    if (response.ok && isObject(parsed)) return { body: parsed };
    return { body: null, error: response.status === 400 && isObject(parsed) ? parsed.error : undefined };
  } catch (error) {
    if (signal?.aborted) throw signal.reason ?? error;
    return { body: null, error: undefined };
  }
}

/**
 * The answer of POST /check/presign for one 402. `url` null: presign takes the URL from the challenge.
 *
 * The seller writes the 402, so a 402 that vet402 cannot read is not the same as a vet402 that cannot be read. When the
 * first read brings no verdict, the URL is asked for alone: BLOCK stops, and when that read works while the terms still
 * cannot be read, the payment stops. `onLookupError` decides only when vet402 does not answer for the URL either.
 */
export async function readPresign(
  settings: PresignSettings,
  challenge: unknown,
  url: string | null,
  selected: Vet402BeforePaymentSelectedRequirements | null | undefined,
): Promise<PresignOutcome> {
  const networkRaw = selected?.network;
  const network = typeof networkRaw === "string" && networkRaw.trim() !== "" ? networkRaw.trim() : undefined;
  const outcome = (decision: Vet402BeforePaymentDecision | undefined): PresignOutcome => ({ decision, unlisted: false, termsMatched: false, confirmed: false });
  const answered = (body: Record<string, unknown>): PresignOutcome => {
    const rows = acceptsOf(body);
    const termsMatched = isObject(selected) && decideSelectedRows(rows, selected, "refuse") === undefined;
    const decision = decide(body, selected, settings.onUnknown, settings.onLookupError);
    const mayPass = settings.unbought !== null && decision !== undefined && isUnboughtListing(body, rowsToPay(rows, selected));
    return {
      decision: mayPass ? undefined : decision,
      unlisted: body.not_in_catalog === true || body.network_unmatched === true,
      termsMatched,
      confirmed: isObject(selected) ? termsMatched : rows.length > 0 && rows.every((row) => row.terms_match === true),
    };
  };

  const first = await askPresign(settings, challenge, url, network);
  if (first.body !== null && first.body.network_unmatched !== true) return answered(first.body);

  const alone = await askPresign(settings, NO_TERMS, url ?? acceptResourceUrlOf(challenge), undefined);
  if (alone.body !== null && (network === undefined ? alone.body.recommendation === "BLOCK" : blocksOtherChains(alone.body))) {
    return outcome(blocked(alone.body));
  }
  if (first.body !== null) return answered(first.body);
  if (alone.body === null && settings.onLookupError === "refuse") {
    return outcome({ abort: true, reason: beforePayMessage("unavailable", "evidence_unavailable") });
  }
  // A chain vet402 does not read: it has no record for this payment, so onUnknown decides.
  if (network !== undefined && first.error === "invalid_network") return outcome(notLookedUp(settings, "invalid_network"));
  if (alone.body === null) return outcome(undefined);
  // vet402 answers for the URL. One more try, in case the first read was cut by a short outage.
  const again = await askPresign(settings, challenge, url, network);
  return again.body === null ? outcome({ abort: true, reason: termsMessage("payment_terms_not_read") }) : answered(again.body);
}

/** Looks up the URL written in the 402. `vet402BeforeSign` looks up the URL the caller called. */
export function vet402BeforePaymentHook(
  options: Vet402BeforePaymentHookOptions = {},
): (ctx: Vet402BeforePaymentContext) => Promise<Vet402BeforePaymentDecision | undefined> {
  const settings = presignSettings(options);
  const look = async (ctx: Vet402BeforePaymentContext): Promise<Pick<PresignOutcome, "decision" | "confirmed">> => {
    const stated = resourceUrlOf(ctx.paymentRequired);
    const url = stated ?? acceptResourceUrlOf(ctx.paymentRequired);
    if (url === null || !isListableUrl(url) || vet402SkipsResourceLookup(url, settings.apiBase)) {
      const decision = notLookedUp(settings, "url_not_looked_up");
      if (decision !== undefined) return { decision, confirmed: false };
      // A URL presign cannot take is also a read that failed. Local URLs and vet402's own API are left to onUnknown.
      const presignRefusesUrl = url === null || (!isListableUrl(url) && !vet402SkipsResourceLookup(url, settings.apiBase));
      const refused = presignRefusesUrl && settings.onLookupError === "refuse";
      return { decision: refused ? { abort: true, reason: beforePayMessage("unavailable", "url_not_looked_up") } : undefined, confirmed: false };
    }
    if (fitsPresign(ctx.paymentRequired)) {
      return readPresign(settings, ctx.paymentRequired, stated, ctx.selectedRequirements);
    }
    const terms = termsOf(ctx.paymentRequired, ctx.selectedRequirements);
    if (!fitsPresign(terms)) return { decision: termsTooLarge(), confirmed: false };
    return readPresign(settings, terms, url, ctx.selectedRequirements);
  };
  return async (ctx) => {
    throwIfAborted(settings.signal);
    return withinUnboughtLimit(settings, ctx, await look(ctx));
  };
}

/**
 * False means do not sign. The MCP client does not say which accept it will pay, so terms allow
 * the signature only when every accept has `terms_match: true`. A mix is false. With `unboughtSellers`, a payment that
 * counts toward the limit needs a 402 with one accept.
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