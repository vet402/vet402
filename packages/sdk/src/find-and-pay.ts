/**
 * findAndPay(source, init, options): pay one row from vet402's free find list.
 *
 * `GET /api/v1/find` takes either `q` (the job text) or `url` (the URL the job started from), never both,
 * and it does not ask for payment. The rows come back in vet402's order.
 *
 * Each row is one `safePay` call with `fallback: "off"` and `maxAttempts: 1`. That keeps the check `safePay`
 * already runs before it signs, and it does not start `safePay`'s own alternative list.
 *
 * The next row is tried only when this row was not signed: vet402 stopped it, the 402 could not be
 * paid, the price was above the remaining cap, or an earlier call already confirmed payment for that
 * same URL and request. Once this call has signed, it returns that row and does not sign another.
 * The nonce, the transaction and the response facts come back on `evidence` whether the answer
 * arrived, did not arrive, or is not known. A 402 that names no transaction, and a facilitator
 * result of `success: false` that names none, are not proof the authorization is unpaid. It can
 * still settle until `validBefore`. A later call that finds that signature still unresolved returns
 * the stored evidence and does not sign a different row.
 *
 * The same URL and request are not signed twice in one call or across calls. The record lives in
 * memory unless the caller passes `signatureStore`. `maxUsd` is the total signed in this call.
 * `maxCandidates` is how many rows may be tried. Defaults are 1 USD and 2 rows.
 */
import { DEFAULT_API_URL } from "./index.js";
import { BALANCE_UNCHECKED, type BalanceShortfall } from "./wallet-balance.js";
import { usdToMicrosFloor } from "./find-buy-ceiling.js";
import { DEFAULT_MAX_PER_TX_USD, spendJobKeySha256 } from "./pay-or-refuse.js";
import { spendLedgerCallStart, type SpendLedger, type SpendLedgerCallStart } from "./spend-ledger.js";
import { DEFAULT_SAFE_PAY_CHECK_TIMEOUT_MS, safePay, type SafePayAttempt, type SafePayOptions, type SafePayResult } from "./safe-pay.js";
import { profileForCaip2 } from "./chain-profile.js";
import { assertRpcUrls, callRpcUrl, checkEvmPayment, otherRpcUrl, reportLedgerJob, type PaymentRpcUrls, type PaymentState } from "./payment-guard.js";
import { VET402_LIMIT_CODES } from "./vet402-limit.js";
import type { SafePayJournalRecord } from "./safe-pay-journal.js";
import type { SafePayReceipt } from "./safe-pay-receipt.js";
import { clientIdentityHeaders } from "./user-agent.js";

/** How many find rows one call may try. The server returns at most three. Two leaves one retry. */
export const DEFAULT_FIND_AND_PAY_MAX_CANDIDATES = 2;

const USDC_UNITS = 1_000_000;
const MAX_CANDIDATES_CAP = 10;

export type FindAndPaySource = { q: string; url?: undefined } | { url: string | URL; q?: undefined };

export type FindAndPayOptions = {
  /** EIP-3009 signer. vet402 never holds it. Same account `safePay` takes. */
  account: SafePayOptions["account"];
  /**
   * Total USD every payment signed in this call may add up to. Default {@link DEFAULT_MAX_PER_TX_USD} (1).
   * Once the signed total reaches it, later rows are not called.
   */
  maxUsd?: number;
  /** Find rows this call may try, after duplicates are dropped. Default 2. An integer from 1 through 10. */
  maxCandidates?: number;
  network?: SafePayOptions["network"];
  allowWarn?: boolean;
  allowUnknown?: boolean;
  apiKey?: string;
  apiUrl?: string;
  fetch?: typeof fetch;
  decisionStore?: string;
  requestTimeoutMs?: number;
  paidResponseTimeoutMs?: number;
  /** Wall-clock limit for the find read and for each vet402 read inside `safePay`. Default 5000 ms. */
  checkTimeoutMs?: number;
  receiptStore?: string;
  onUndelivered?: SafePayOptions["onUndelivered"];
  /**
   * Remembers a URL and request that were already signed. The default is one memory record for
   * this process. Pass {@link createFindAndPaySignatureStore} to start a fresh job.
   */
  signatureStore?: FindAndPaySignatureStore;
  /** JSON-RPC URL read when a signed payment's result is unclear. Default: the chain's public RPC. `null` reads nothing. */
  rpcUrl?: string | null;
  /** JSON-RPC URL per chain, for earlier payments of the same request on another chain. Default: their public RPC. Not read when `rpcUrl` is null. */
  rpcUrls?: PaymentRpcUrls;
  /** How long the chain is read again for a payment whose answer was lost. Default 4000 ms. */
  chainCheckMs?: number;
  /** Limits on the body of the paid answer. Defaults 100 MiB and 120000 ms. */
  maxResponseBytes?: number;
  responseBodyTimeoutMs?: number;
  spendLedger?: SpendLedger;
  /** From `spendLedgerCallStart(spendLedger)`, for a caller that does other work first. Default: taken when this function starts. */
  callStart?: SpendLedgerCallStart;
  /**
   * Reads the USDC balance of the wallet right before it is asked to sign. When it is below the price, or below the price
   * plus what earlier payments on `spendLedger` can still take, nothing is signed and nothing is reserved: the reason code
   * is `payer_insufficient_balance`, and `balance_shortfall` has the figures. The same call can be made again right after
   * USDC was added. A balance that cannot be read in 3 seconds does not stop the payment, and `balance_unchecked` is among
   * the reason codes. Default false.
   */
  checkBalance?: boolean;
};

/**
 * Why a remembered signature must not be signed again.
 * `paid` is not kept in the store: the answer arrived in full, so the same job later is a new purchase.
 * `expired_unused`: the chain showed that the payment can never settle, so this record no longer holds the call.
 * `declined` is no longer written. An older record with that outcome holds the call, same as `unknown`.
 */
export type FindAndPaySignatureOutcome = "declined" | "unknown" | "unexpected" | "paid" | "expired_unused";

/** One signature `findAndPay` has already made for a URL and request. */
export type FindAndPaySignedRecord = {
  url: string;
  nonce: string | null;
  txHash: string | null;
  outcome: FindAndPaySignatureOutcome;
  responseStatus: number | null;
  contentType: string | null;
  deliveryReason: string | null;
  paymentState?: PaymentState;
  /** What was signed, without the signature. The next call reads the chain with it. A record without it holds the job. */
  authorization?: SafePayJournalRecord;
};

/**
 * A record the caller can keep. `get` returns undefined when this URL and request have not been signed. A payment that
 * stopped the walk is kept under a second key, made from the source and the request. The next call with the same source
 * then stops there, also when vet402's list cannot be read or has changed.
 */
export type FindAndPaySignatureStore = {
  get(key: string): FindAndPaySignedRecord | undefined;
  put(key: string, record: FindAndPaySignedRecord): void;
};

/** Jobs running now, per store. Kept in memory only, so a crash leaves nothing behind. */
const jobsInFlight = new WeakMap<FindAndPaySignatureStore, Set<string>>();

export function createFindAndPaySignatureStore(): FindAndPaySignatureStore {
  const map = new Map<string, FindAndPaySignedRecord>();
  return {
    get: (key) => map.get(key),
    put: (key, record) => {
      map.set(key, record);
    },
  };
}

const defaultSignatureStore = createFindAndPaySignatureStore();

/** A candidate that was paid and whose answer did not arrive. */
export type FindAndPayUndelivered = {
  url: string;
  /** Transaction the seller named. Null when the seller named none. */
  txHash: string | null;
  /** The seller's answer. Null when none arrived (a timeout after the signature, for example). */
  response: Response | null;
  receipt: SafePayReceipt | null;
  amountUsd: number;
  /** Why it did not count as delivered (`empty_body`, `status_not_2xx`, `no_response`, ...). */
  reason: string;
};

export type FindAndPayStatus =
  | "paid"
  | "no_payment_required"
  | "failed"
  | "refused"
  | "paid_outcome_unknown"
  | "paid_delivered_unexpected";

/** Nonce, transaction and response facts for a signed row whose outcome stopped the walk. */
export type FindAndPayEvidence = {
  url: string;
  nonce: string | null;
  txHash: string | null;
  response: {
    status: number | null;
    contentType: string | null;
    deliveryReason: string;
  };
};

export type FindAndPayResult = {
  /**
   * "paid": a row was signed, the seller confirmed settlement, and the answer arrived. No later row is tried.
   * "no_payment_required": a row answered with a body and did not ask for payment.
   * "failed": a body arrived after a signature without a confirmed settlement. The authorization may still settle. No later row is tried.
   * "refused": nothing was signed and no answer arrived.
   * "paid_outcome_unknown": a payment was signed and the answer did not arrive. That includes a timeout, a dropped response, an unreadable body, and a 402 that names no transaction. No later row is tried.
   * "paid_delivered_unexpected": a payment was signed and a response arrived that is not the declared answer, or a settlement transaction exists without that answer. No later row is tried.
   */
  status: FindAndPayStatus;
  /** The URL whose answer is in `response`. Null when none arrived. */
  finalUrl: string | null;
  response: Response | null;
  /** Receipt for the answer in `response`, when that answer was paid. Null otherwise. */
  receipt: SafePayReceipt | null;
  /** Paid rows whose answer did not arrive, in the order they were tried. */
  undelivered: FindAndPayUndelivered[];
  /** USD signed in this call. Never above `maxUsd`. */
  spentUsd: number;
  reasonCodes: string[];
  /** Set when a signature stopped the walk, from this call or an earlier one. Null when nothing stopped it. */
  evidence: FindAndPayEvidence | null;
  /** What happened to the money: "paid", "may_have_paid" or "not_paid". An earlier payment that stopped the walk counts. */
  paymentState: PaymentState;
  /** Set with `payer_insufficient_balance`: what the wallet holds and what the payment needs. No other row was tried. */
  balance_shortfall?: BalanceShortfall;
};

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** https URL with the fragment removed, so a second copy of the same row is not paid. */
export function candidateKey(raw: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  parsed.hash = "";
  return parsed.toString();
}

export function readSource(source: FindAndPaySource): { kind: "q"; value: string } | { kind: "url"; value: string } {
  if (source === null || typeof source !== "object") {
    throw new Error("invalid_query: pass { q } or { url }");
  }
  const rec = source as { q?: unknown; url?: unknown };
  const hasQ = rec.q !== undefined;
  const hasUrl = rec.url !== undefined;
  if (hasQ === hasUrl) throw new Error("invalid_query: pass exactly one of q or url");
  if (hasQ) {
    if (typeof rec.q !== "string") throw new Error("invalid_query: q must be a string");
    const q = rec.q.trim();
    if (q.length < 3 || q.length > 80) throw new Error("invalid_query: q must be 3 to 80 characters");
    return { kind: "q", value: q };
  }
  const url = rec.url instanceof URL ? rec.url.toString() : rec.url;
  if (typeof url !== "string") throw new Error("invalid_url: pass the URL as a string or URL");
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("invalid_url: pass an absolute https URL");
  }
  if (parsed.protocol !== "https:") throw new Error("invalid_url: the URL must use https");
  return { kind: "url", value: url };
}

function validate(options: FindAndPayOptions): { maxMicros: number; maxCandidates: number; checkTimeoutMs: number } {
  if (!options || options.account === undefined || options.account === null) throw new Error("invalid_payer: pass account");
  const maxUsd = options.maxUsd ?? DEFAULT_MAX_PER_TX_USD;
  if (typeof maxUsd !== "number" || !Number.isFinite(maxUsd) || maxUsd <= 0) throw new Error("invalid_max_usd: pass a positive number");
  const maxCandidates = options.maxCandidates ?? DEFAULT_FIND_AND_PAY_MAX_CANDIDATES;
  if (!Number.isInteger(maxCandidates) || maxCandidates < 1 || maxCandidates > MAX_CANDIDATES_CAP) {
    throw new Error("invalid_max_candidates: pass an integer from 1 through 10");
  }
  const checkTimeoutMs = options.checkTimeoutMs ?? DEFAULT_SAFE_PAY_CHECK_TIMEOUT_MS;
  if (!Number.isInteger(checkTimeoutMs) || checkTimeoutMs < 1 || checkTimeoutMs > 2_147_483_647) {
    throw new Error("invalid_check_timeout_ms: pass an integer from 1 through 2147483647");
  }
  assertRpcUrls(options.rpcUrls);
  const capMicros = usdToMicrosFloor(maxUsd);
  if (capMicros === null) throw new Error("invalid_max_usd: pass a positive number");
  return { maxMicros: Number(capMicros), maxCandidates, checkTimeoutMs };
}

function blank(status: FindAndPayStatus, reasonCodes: string[]): FindAndPayResult {
  return {
    status,
    finalUrl: null,
    response: null,
    receipt: null,
    undelivered: [],
    spentUsd: 0,
    reasonCodes,
    evidence: null,
    paymentState: "not_paid",
  };
}

function bytesKey(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i] ?? 0);
  return btoa(binary);
}

function requestBodyKey(body: BodyInit | null | undefined): string {
  if (body === undefined || body === null) return "";
  if (typeof body === "string") return body;
  if (body instanceof URLSearchParams) return body.toString();
  if (body instanceof ArrayBuffer) return bytesKey(new Uint8Array(body));
  if (ArrayBuffer.isView(body)) return bytesKey(new Uint8Array(body.buffer, body.byteOffset, body.byteLength));
  return "";
}

function signatureKey(url: string, init: RequestInit | undefined): string {
  const method = (init?.method ?? "GET").toUpperCase();
  return `${method}\n${url}\n${requestBodyKey(init?.body)}`;
}

/** The job: the wallet and what was asked for, whatever sellers vet402 lists for it. */
function jobKey(query: { kind: string; value: string }, init: RequestInit | undefined, payer: string): string {
  return `job ${query.kind} ${payer.toLowerCase()}\n${signatureKey(query.value, init)}`;
}

function signedAttempt(result: SafePayResult): SafePayAttempt | undefined {
  return [...result.attempts].reverse().find((attempt) => attempt.signed);
}

function stopKind(result: SafePayResult): "paid_outcome_unknown" | "paid_delivered_unexpected" {
  const reason = result.delivery?.reason ?? "";
  if (reason === "content_type_mismatch") return "paid_delivered_unexpected";
  const tx = signedAttempt(result)?.txHash ?? null;
  if (tx && result.response !== null && reason === "status_not_2xx") return "paid_delivered_unexpected";
  return "paid_outcome_unknown";
}

function evidenceOf(url: string, result: SafePayResult): FindAndPayEvidence {
  const signed = signedAttempt(result);
  return {
    url,
    nonce: signed?.nonce ?? null,
    txHash: signed?.txHash ?? null,
    response: {
      status: result.response?.status ?? null,
      contentType: result.response?.headers.get("content-type") ?? null,
      deliveryReason: result.delivery?.reason ?? "no_response",
    },
  };
}

type TypedPayment = Parameters<SafePayOptions["account"]["signTypedData"]>[0];

/** The facts of a payment authorization the wallet is about to sign. Null for anything else it signs. */
function authorizationOf(typed: TypedPayment, url: string): SafePayJournalRecord | null {
  if (typed.primaryType !== "TransferWithAuthorization" && typed.primaryType !== "ReceiveWithAuthorization") return null;
  const { domain, message } = typed as unknown as { domain: Record<string, unknown>; message: Record<string, unknown> };
  return {
    idempotencyKey: "", resource: url, network: `eip155:${String(domain.chainId)}`, chainId: Number(domain.chainId),
    payer: String(message.from), payTo: String(message.to), asset: String(domain.verifyingContract), amount: String(message.value),
    nonce: String(message.nonce), validAfter: String(message.validAfter), validBefore: String(message.validBefore),
    recordedAt: new Date().toISOString(), state: "signing", txHash: null,
  };
}

/**
 * The remembered payment that still holds `key`, after the chain was read once for it. Undefined when nothing does.
 * Only a payment the chain shows as expired unused lets go. One it cannot read, or that can still settle, holds.
 */
async function openPayment(
  store: FindAndPaySignatureStore,
  key: string,
  otherKeys: (record: FindAndPaySignedRecord) => string[],
  chain: { network: SafePayOptions["network"]; rpcUrl: string | null | undefined; rpcUrls: PaymentRpcUrls | undefined; fetch: typeof fetch },
): Promise<FindAndPaySignedRecord | undefined> {
  const prior = store.get(key);
  if (prior === undefined || prior.outcome === "expired_unused") return undefined;
  const { authorization, nonce } = prior;
  if (authorization === undefined || authorization.nonce !== nonce || prior.outcome === "paid" || prior.paymentState === "paid") return prior;
  const profile = profileForCaip2(authorization.network);
  if (profile === null) return prior;
  const check = await checkEvmPayment({
    record: { ...authorization, txHash: prior.txHash },
    profile,
    rpcUrl: (profile.name === (chain.network ?? "base") ? callRpcUrl : otherRpcUrl)(profile.name, chain.rpcUrl, chain.rpcUrls),
    fetch: chain.fetch,
  });
  if (check.kind !== "used" && check.kind !== "expired_unused") return prior;
  const now: FindAndPaySignedRecord =
    check.kind === "used"
      ? { ...prior, paymentState: "paid", txHash: check.txHash ?? prior.txHash }
      : { ...prior, paymentState: undefined, outcome: "expired_unused" };
  // The same payment is kept under its URL and under its job. A record of another payment is left alone.
  for (const k of new Set([key, ...otherKeys(prior)])) if (store.get(k)?.nonce === nonce) store.put(k, now);
  return check.kind === "used" ? now : undefined;
}

function remember(
  store: FindAndPaySignatureStore,
  key: string,
  job: string,
  url: string,
  result: SafePayResult,
  outcome: FindAndPaySignatureOutcome,
  authorization: SafePayJournalRecord | null,
): void {
  const signed = signedAttempt(result);
  if (!signed) return;
  const record: FindAndPaySignedRecord = {
    url,
    nonce: signed.nonce,
    txHash: signed.txHash,
    outcome,
    responseStatus: result.response?.status ?? null,
    contentType: result.response?.headers.get("content-type") ?? null,
    deliveryReason: result.delivery?.reason ?? null,
    paymentState: result.paymentState,
    ...(authorization === null ? {} : { authorization }),
  };
  if (outcome !== "paid") {
    store.put(key, record);
    store.put(job, record);
  }
}

function held(
  prior: FindAndPaySignedRecord,
  undelivered: FindAndPayUndelivered[],
  spentMicros: number,
  extra: string[],
): FindAndPayResult {
  return {
    status: prior.outcome === "unexpected" ? "paid_delivered_unexpected" : "paid_outcome_unknown",
    finalUrl: prior.url,
    response: null,
    receipt: null,
    undelivered,
    spentUsd: spentMicros / USDC_UNITS,
    reasonCodes: ["already_signed", ...extra],
    evidence: {
      url: prior.url,
      nonce: prior.nonce,
      txHash: prior.txHash,
      response: {
        status: prior.responseStatus,
        contentType: prior.contentType,
        deliveryReason: prior.deliveryReason ?? "no_response",
      },
    },
    paymentState: prior.paymentState === "paid" ? "paid" : "may_have_paid",
  };
}

function signedMicrosOf(result: SafePayResult): number {
  const amount = result.receipt?.message.amount;
  if (typeof amount === "string" && /^[0-9]+$/.test(amount)) {
    const n = Number(amount);
    if (Number.isSafeInteger(n) && n > 0) return n;
  }
  if (!result.attempts.some((a) => a.signed)) return 0;
  const fromSpent = Math.round(result.spentUsd * USDC_UNITS);
  return fromSpent > 0 ? fromSpent : 0;
}

function rowsOf(body: Record<string, unknown>): string[] | null {
  if (!Array.isArray(body.alternatives)) return null;
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const row of body.alternatives) {
    if (!isObject(row) || typeof row.url !== "string") continue;
    const key = candidateKey(row.url);
    if (key === null || seen.has(key)) continue;
    seen.add(key);
    urls.push(key);
  }
  return urls;
}

export async function findAndPay(
  source: FindAndPaySource,
  init: RequestInit | undefined,
  options: FindAndPayOptions,
): Promise<FindAndPayResult> {
  const result = await findAndPayOnce(source, init, options);
  if (result.paymentState !== "not_paid" || options.spendLedger === undefined) return result;
  // The signature store of this call may be new. The ledger also knows what earlier processes paid for the job.
  const job = jobKey(readSource(source), init, String(options.account.address));
  const earlier = await reportLedgerJob({
    ledger: options.spendLedger, jobKeys: [await spendJobKeySha256(job)], rpcUrl: options.rpcUrl, rpcUrls: options.rpcUrls, fetch: options.fetch ?? globalThis.fetch,
  });
  if (earlier.paymentState === "not_paid") return result;
  const reasonCodes = [...new Set([...result.reasonCodes, ...(earlier.reasonCodes ?? [])])];
  if (earlier.unreadable) return { ...result, paymentState: earlier.paymentState, reasonCodes };
  const row = earlier.previousPayment;
  return {
    ...result,
    status: result.status === "refused" ? "paid_outcome_unknown" : result.status,
    paymentState: earlier.paymentState,
    reasonCodes: ["already_signed", ...reasonCodes],
    evidence: result.evidence ?? {
      url: row?.resource ?? "", nonce: row?.nonce ?? null, txHash: row?.txHash ?? null,
      response: { status: null, contentType: null, deliveryReason: "no_response" },
    },
  };
}

async function findAndPayOnce(
  source: FindAndPaySource,
  init: RequestInit | undefined,
  options: FindAndPayOptions,
): Promise<FindAndPayResult> {
  const query = readSource(source);
  const { maxMicros, maxCandidates, checkTimeoutMs } = validate(options);
  const callStart = options.callStart ?? (options.spendLedger === undefined ? undefined : await spendLedgerCallStart(options.spendLedger));
  const fetchFn = options.fetch ?? globalThis.fetch;
  const apiBase = (options.apiUrl ?? DEFAULT_API_URL).replace(/\/$/, "");
  const params = new URLSearchParams();
  params.set(query.kind, query.value);
  const store = options.signatureStore ?? defaultSignatureStore;
  const job = jobKey(query, init, String(options.account.address));
  const jobKeyHex = options.spendLedger === undefined ? null : await spendJobKeySha256(job);
  // The same job started twice at once: the second call stops here and has signed nothing.
  const running = jobsInFlight.get(store) ?? new Set<string>();
  if (running.has(job)) {
    const open = store.get(job);
    return open === undefined || open.outcome === "expired_unused" ? blank("refused", ["same_job_in_progress"]) : held(open, [], 0, []);
  }
  running.add(job);
  jobsInFlight.set(store, running);
  try {
  const chain = { network: options.network, rpcUrl: options.rpcUrl, rpcUrls: options.rpcUrls, fetch: fetchFn };
  // Before the list is read, so every return below is for a job without an open payment.
  const open = await openPayment(store, job, (r) => [signatureKey(r.url, init)], chain);
  if (open) return held(open, [], 0, []);

  let found: Response;
  try {
    found = await fetchFn(`${apiBase}/find?${params.toString()}`, {
      method: "GET",
      headers: clientIdentityHeaders(),
      signal: AbortSignal.timeout(checkTimeoutMs),
    });
  } catch {
    return blank("refused", ["find_unavailable"]);
  }
  if (!found.ok) return blank("refused", ["find_unavailable"]);

  let parsed: unknown;
  try {
    parsed = await found.json();
  } catch {
    return blank("refused", ["find_unavailable"]);
  }
  if (!isObject(parsed)) return blank("refused", ["find_unavailable"]);
  const rows = rowsOf(parsed);
  if (rows === null) return blank("refused", ["find_unavailable"]);
  if (rows.length === 0) return blank("refused", ["find_empty"]);

  const extra: string[] = [];
  if (rows.length > maxCandidates) extra.push("max_candidates");
  const selected = rows.slice(0, maxCandidates);

  const undelivered: FindAndPayUndelivered[] = [];
  let spentMicros = 0;
  /** Limits of vet402 that left a row unchecked. Named only when no row was paid. */
  const limits = new Set<string>();

  const payThrough: Omit<SafePayOptions, "account" | "maxUsd" | "fallback" | "maxAttempts"> = {
    ...(options.network === undefined ? {} : { network: options.network }),
    ...(options.allowWarn === undefined ? {} : { allowWarn: options.allowWarn }),
    ...(options.allowUnknown === undefined ? {} : { allowUnknown: options.allowUnknown }),
    ...(options.apiKey === undefined ? {} : { apiKey: options.apiKey }),
    ...(options.apiUrl === undefined ? {} : { apiUrl: options.apiUrl }),
    ...(options.decisionStore === undefined ? {} : { decisionStore: options.decisionStore }),
    ...(options.requestTimeoutMs === undefined ? {} : { requestTimeoutMs: options.requestTimeoutMs }),
    ...(options.paidResponseTimeoutMs === undefined ? {} : { paidResponseTimeoutMs: options.paidResponseTimeoutMs }),
    ...(options.receiptStore === undefined ? {} : { receiptStore: options.receiptStore }),
    ...(options.onUndelivered === undefined ? {} : { onUndelivered: options.onUndelivered }),
    ...(options.rpcUrl === undefined ? {} : { rpcUrl: options.rpcUrl }),
    ...(options.rpcUrls === undefined ? {} : { rpcUrls: options.rpcUrls }),
    ...(options.chainCheckMs === undefined ? {} : { chainCheckMs: options.chainCheckMs }),
    ...(options.maxResponseBytes === undefined ? {} : { maxResponseBytes: options.maxResponseBytes }),
    ...(options.responseBodyTimeoutMs === undefined ? {} : { responseBodyTimeoutMs: options.responseBodyTimeoutMs }),
    // A store the caller made is a fresh job, so what this process remembers for other jobs does not hold it.
    ...(options.signatureStore === undefined ? {} : { journalScope: options.signatureStore }),
    ...(options.spendLedger === undefined ? {} : { spendLedger: options.spendLedger }),
    ...(callStart === undefined ? {} : { callStart }),
    ...(options.checkBalance === true ? { checkBalance: true } : {}),
    ...(jobKeyHex === null ? {} : { jobKeys: [jobKeyHex] }),
    fetch: fetchFn,
    checkTimeoutMs,
  };

  for (const url of selected) {
    if (spentMicros >= maxMicros) {
      extra.push("budget_exhausted");
      break;
    }
    const key = signatureKey(url, init);
    const prior = await openPayment(store, key, () => [job], chain);
    if (prior) {
      if (prior.outcome !== "paid") {
        store.put(job, prior);
        return held(prior, undelivered, spentMicros, extra);
      }
      continue;
    }
    const remaining = maxMicros - spentMicros;
    let authorization: SafePayJournalRecord | null = null;
    const account: SafePayOptions["account"] = {
      // Read only when a payment asks for it, so a refusal never touches the wallet.
      get address() {
        return options.account.address;
      },
      signTypedData: (typed) => {
        authorization = authorizationOf(typed, url) ?? authorization;
        return options.account.signTypedData(typed);
      },
    };
    const result = await safePay(url, init, {
      ...payThrough,
      account,
      maxUsd: remaining / USDC_UNITS,
      maxAttempts: 1,
      fallback: "off",
    });
    const added = signedMicrosOf(result);
    if (added > 0) spentMicros += added;
    const signed = signedAttempt(result);
    const bodyArrived = result.delivery?.delivered === true && result.response !== null;
    if (signed && spentMicros >= maxMicros) extra.push("budget_exhausted");
    if (bodyArrived && result.reasonCodes.includes(BALANCE_UNCHECKED) && result.status === "paid") extra.push(BALANCE_UNCHECKED);

    if (bodyArrived && (result.status === "no_payment_required" || result.status === "paid" || signed)) {
      if (signed) remember(store, key, job, url, result, result.status === "paid" ? "paid" : "unknown", authorization);
      const status: FindAndPayStatus =
        result.status === "no_payment_required" ? "no_payment_required"
        : result.status === "paid" ? "paid"
        : "failed";
      return {
        status,
        finalUrl: result.finalUrl ?? url,
        response: result.response,
        receipt: result.receipt,
        undelivered,
        spentUsd: spentMicros / USDC_UNITS,
        reasonCodes: status === "failed" ? [...result.reasonCodes, ...extra] : extra,
        evidence: signed ? evidenceOf(url, result) : null,
        paymentState: result.paymentState,
      };
    }

    if (signed) {
      const kind = stopKind(result);
      remember(store, key, job, url, result, kind === "paid_delivered_unexpected" ? "unexpected" : "unknown", authorization);
      undelivered.push({
        url,
        txHash: signed.txHash ?? result.refundRequest?.txHash ?? null,
        response: result.response,
        receipt: result.receipt,
        amountUsd: added / USDC_UNITS,
        reason: result.delivery?.reason ?? "undelivered",
      });
      const reasonCodes = [...result.reasonCodes, ...extra];
      const deliveryReason = result.delivery?.reason;
      if (deliveryReason && !reasonCodes.includes(deliveryReason)) reasonCodes.push(deliveryReason);
      return {
        status: kind,
        finalUrl: url,
        response: result.response,
        receipt: result.receipt,
        undelivered,
        spentUsd: spentMicros / USDC_UNITS,
        reasonCodes,
        evidence: evidenceOf(url, result),
        paymentState: result.paymentState,
      };
    }

    // safePay stopped because this request already has a payment. Trying another seller could pay for the job twice.
    if (result.status === "authorization_pending" || result.status === "already_paid") {
      const earlier = result.previousPayment;
      const record: FindAndPaySignedRecord = {
        url, nonce: earlier?.nonce ?? null, txHash: earlier?.txHash ?? null, outcome: "unknown",
        responseStatus: null, contentType: null, deliveryReason: null, paymentState: result.paymentState,
        ...(earlier === null ? {} : { authorization: earlier }),
      };
      store.put(job, record);
      return held(record, undelivered, spentMicros, [...result.reasonCodes, ...extra]);
    }
    // The wallet cannot cover this row. Whether to add money or to buy something cheaper is for the owner to say.
    if (result.balance_shortfall !== undefined) {
      return { ...blank("refused", [...result.reasonCodes, ...extra]), balance_shortfall: result.balance_shortfall };
    }
    for (const word of VET402_LIMIT_CODES) if (result.reasonCodes.includes(word)) limits.add(word);
  }

  // A signature or an earlier payment returns inside the loop, so nothing was signed here.
  return { ...blank("refused", limits.size === 0 ? extra : ["evidence_unavailable", ...limits, ...extra]), spentUsd: spentMicros / USDC_UNITS };
  } finally {
    running.delete(job);
  }
}
