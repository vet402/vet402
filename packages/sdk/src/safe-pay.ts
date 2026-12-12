/**
 * safePay(url, init, options): pay through vet402, and when vet402 stops the payment, try a seller
 * vet402 has seen deliver the same use.
 *
 * This file adds no second judgment on whether to sign. Every payment goes through pay(), which
 * goes through payOrRefuse. safePay only decides which URL to hand to pay() next and when to stop.
 *
 * Rules (SAFE_PAY_ROADMAP A1 to A6, B1 to B3):
 * - The first URL is the caller's. When pay() refuses it because vet402 said WARN or BLOCK, or has no
 *   record of it, safePay reads the alternatives vet402 attached to that decision.
 * - When the first URL sends no 402 at all (an error status other than 402, or no answer), pay() stops
 *   before it asks vet402 and nothing is signed. safePay then reads vet402's decision for that URL itself
 *   and treats WARN, BLOCK or no record the same way. A 2xx answer is the answer, and nothing else is tried.
 * - An alternative is called with the original URL's query. A name the original sets replaces the same
 *   name on the alternative. The method, headers and body are the caller's init, unchanged.
 * - An alternative is paid automatically only when vet402 gave both the original listing and the
 *   alternative row an `inputShapeHash` (a hash of the declared input shape alone) and the two are
 *   equal. Every other alternative is returned in `alternatives` for the caller to decide.
 * - At most one payment succeeds. Once an answer arrives, nothing else is tried.
 * - When pay() returns "failed" with `signed: true`, a payment may be on chain, so safePay stops and
 *   counts that amount against `maxUsd`.
 * - `maxUsd` caps the total of every payment signed in this call. `maxAttempts` caps pay() calls.
 * - When vet402 is slow or unreadable, safePay returns "degraded" and pays nothing more by default.
 * - Requests to vet402's API name `vet402-sdk/<version> safePay`. Requests to sellers carry no SDK name.
 * - After a payment, the answer is checked for delivery (B1), a receipt is signed by the buyer's
 *   wallet (B2), and an undelivered payment gets a refund request the caller can send (B3).
 *   vet402 stores none of this and sends nothing.
 * - With `idempotencyKey`, the authorization's nonce, payer, payTo, asset, amount and network are written to
 *   `paymentJournal` before the wallet signs. A later call with the same key reads the chain through `rpcUrl`
 *   first: a used nonce returns "already_paid", an unused one still inside validBefore returns
 *   "authorization_pending", and only an unused, expired one may be paid again. No `rpcUrl` means no retry pays.
 * - With `confirmations` above 0, a paid call waits for that many blocks on the settlement transaction and
 *   reports it in `confirmation`. 0 (default) reads nothing from the chain.
 */
import { CHAIN_PROFILES } from "./chain-profile.js";
import { DEFAULT_API_URL } from "./index.js";
import { pay, type PayOptions, type PayResult, type PayStatus } from "./pay.js";
import { DEFAULT_MAX_PER_TX_USD } from "./pay-or-refuse.js";
import { decodePaymentRequired, judgeDelivery, readDeclaredOutput, type SafePayDelivery } from "./safe-pay-delivery.js";
import {
  checkJournalRecord,
  defaultPaymentJournal,
  rpcCaller,
  waitForConfirmations,
  type SafePayConfirmation,
  type SafePayJournal,
  type SafePayJournalRecord,
} from "./safe-pay-journal.js";
import { sha256Hex, signSafePayReceipt, ZERO_BYTES32, type SafePayReceipt } from "./safe-pay-receipt.js";
import { clientIdentityHeaders, SDK_SAFEPAY_USER_AGENT, SDK_USER_AGENT } from "./user-agent.js";
import { toPayArgs } from "./vet402-fetch.js";

/** Default cap on pay() calls in one safePay call, the original URL included. */
export const DEFAULT_SAFE_PAY_MAX_ATTEMPTS = 3;
/** Default wall-clock limit for each vet402 read (resolve and decision) inside safePay. */
export const DEFAULT_SAFE_PAY_CHECK_TIMEOUT_MS = 5_000;
/** Default limit on waiting for `confirmations` blocks after a payment. */
export const DEFAULT_SAFE_PAY_CONFIRMATION_TIMEOUT_MS = 120_000;

const USDC_UNITS = 1_000_000;

export type SafePayOptions = Omit<PayOptions, "maxUsd"> & {
  /** "same-use" (default) tries vet402's alternatives. "off" makes one pay() call and stops. */
  fallback?: "same-use" | "off";
  /** pay() calls in this call, the original URL included. Default 3. */
  maxAttempts?: number;
  /** Total USD every payment signed in this call may add up to. Default 1. */
  maxUsd?: number;
  /**
   * Wall-clock limit for each vet402 read (resolve and decision). Default 5000 ms. Past it the call
   * returns "degraded" and nothing is signed for that URL.
   */
  checkTimeoutMs?: number;
  /**
   * What to do when vet402 cannot be read for an alternative. "stop" (default) returns "degraded".
   * "next" moves to the next alternative. Neither pays a URL vet402 did not answer for.
   */
  onDegraded?: "stop" | "next";
  /** JSONL path. Each receipt is appended as one line. Nothing is written unless this is set. */
  receiptStore?: string;
  /** Called with the refund request when a payment was signed and the answer did not arrive. */
  onUndelivered?: (request: SafePayRefundRequest) => void | Promise<void>;
  /**
   * The caller's name for this job. Calls with the same key share one payment: the signed authorization is
   * written to `paymentJournal` before the wallet signs, and a later call checks the chain before signing again.
   */
  idempotencyKey?: string;
  /** Where records are kept. Default: an in-memory journal that does not survive a restart. Used only with `idempotencyKey`. */
  paymentJournal?: SafePayJournal;
  /** JSON-RPC URL for the payment chain. Needed to clear an earlier record, and for `confirmations`. */
  rpcUrl?: string;
  /** Blocks to wait for on the settlement transaction before `confirmation.confirmed` is true. Default 0 (no chain read). */
  confirmations?: number;
  /** Limit on that wait. Default 120000 ms. */
  confirmationTimeoutMs?: number;
};

export type SafePayAttemptOutcome = PayStatus | "degraded" | "input_shape_changed";

export type SafePayAttempt = {
  url: string;
  role: "original" | "alternative";
  /** vet402's verdict word for this URL. Null when vet402 returned none. */
  recommendation: string | null;
  /** True when pay() returned "paid". */
  paid: boolean;
  /** True when a payment authorization was signed (money may have moved even when `paid` is false). */
  signed: boolean;
  /** EIP-3009 nonce, or the Solana memo, when this attempt signed. Null otherwise. */
  nonce: string | null;
  txHash: string | null;
  /** USD signed in this attempt. 0 when nothing was signed. */
  amountUsd: number;
  outcome: SafePayAttemptOutcome;
  reasonCodes: string[];
};

export type SafePayCandidate = {
  host: string;
  resourceUrl: string;
  network: string | null;
  deliveredCount: number;
  lastDeliveredAt: string;
  /** Null when vet402 sent none. */
  inputShapeHash: string | null;
  /**
   * Why safePay did not pay it: "input_shape_unknown" (a hash is missing on either side),
   * "input_shape_differs", "network_differs", "not_tried" (attempts or budget ran out, or the
   * call stopped first).
   */
  notPaidBecause: "input_shape_unknown" | "input_shape_differs" | "network_differs" | "not_tried";
};

export type SafePayRefundRequest = {
  /** The paid URL and the seller's payee address. */
  resource: string;
  payTo: string | null;
  network: string | null;
  amount: string | null;
  txHash: string | null;
  /** Why it counts as not delivered (the B1 reason). */
  reason: string;
  /** Plain English text the caller can send to the seller. Nothing is sent by vet402. */
  subject: string;
  text: string;
  evidence: {
    receipt: SafePayReceipt | null;
    paymentRequired: string | null;
    responseStatus: number | null;
    bodySha256: string | null;
  };
};

/**
 * "already_paid": an earlier call with the same `idempotencyKey` signed an authorization that the chain shows as used.
 * "authorization_pending": an earlier authorization may still settle, or could not be checked, so nothing was signed.
 */
export type SafePayStatus = PayStatus | "degraded" | "already_paid" | "authorization_pending";

export type SafePayResult = {
  status: SafePayStatus;
  /** The URL whose answer is in `response`. Null when no answer arrived. */
  finalUrl: string | null;
  /** The answer, body intact. Null when none. */
  response: Response | null;
  attempts: SafePayAttempt[];
  /** Alternatives vet402 named that safePay did not pay. */
  alternatives: SafePayCandidate[];
  /** USD signed in this call, across every attempt. Never above `maxUsd`. */
  spentUsd: number;
  /** B1 result for the answer in `response`, or for a signed payment with no answer. Null when nothing was paid or answered. */
  delivery: SafePayDelivery | null;
  /** B2 receipt for the signed payment. Null when nothing was signed. */
  receipt: SafePayReceipt | null;
  /** B3, when a payment was signed and the answer did not arrive. */
  refundRequest: SafePayRefundRequest | null;
  /** Reason codes of the last attempt, plus safePay's own ("budget_exhausted", "max_attempts", ...). */
  reasonCodes: string[];
  /** Set when appending to `receiptStore` failed. */
  receiptStoreError: string | null;
  /** The record an earlier call with the same `idempotencyKey` left. Null without a key or record. */
  previousPayment: SafePayJournalRecord | null;
  /** The block wait for `confirmations`. Null when `confirmations` is 0 or nothing was paid. */
  confirmation: SafePayConfirmation | null;
};

type DecisionAlternativeRow = {
  host?: unknown;
  resourceUrl?: unknown;
  network?: unknown;
  deliveredCount?: unknown;
  lastDeliveredAt?: unknown;
  inputShapeHash?: unknown;
};

/** What the wrapping fetch saw during one pay() call. */
type Capture = {
  degraded: boolean;
  noRecord: boolean;
  shapeChanged: boolean;
  decision: Record<string, unknown> | null;
  paymentRequired: string | null;
};

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function hashOf(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v : null;
}

/** The largest whole number of micro-USD whose USD value pay() would accept under `usd`. */
function usdToMicrosFloor(usd: number): number {
  let m = Math.floor(usd * USDC_UNITS);
  while ((m + 1) / USDC_UNITS <= usd) m += 1;
  while (m > 0 && m / USDC_UNITS > usd) m -= 1;
  return m;
}

function microsOfAmount(amount: string | null | undefined): number | null {
  if (typeof amount !== "string" || !/^[0-9]+$/.test(amount)) return null;
  const n = Number(amount);
  return Number.isSafeInteger(n) ? n : null;
}

function timedOut(): DOMException {
  return new DOMException("vet402 read took longer than checkTimeoutMs", "TimeoutError");
}

function withDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(timedOut()), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * The fetch handed to pay(). It changes nothing a seller sees. On vet402's API it renames the SDK
 * as `vet402-sdk/<v> safePay`, bounds the resolve and decision reads, and keeps a copy of the
 * decision so safePay can read the alternatives without a second request.
 */
function capturingFetch(
  base: typeof fetch,
  apiBase: string,
  resource: string,
  checkTimeoutMs: number,
  expectInputShapeHash: string | null,
  cap: Capture,
): typeof fetch {
  return async (input, init) => {
    const target = input instanceof Request ? input.url : String(input);
    if (!target.startsWith(`${apiBase}/`)) {
      const res = await base(input, init);
      if (target === resource && res.status === 402) cap.paymentRequired = res.headers.get("payment-required");
      return res;
    }
    const headers = new Headers(init?.headers);
    if (headers.get("user-agent") === SDK_USER_AGENT) headers.set("user-agent", SDK_SAFEPAY_USER_AGENT);
    const next: RequestInit = { ...init, headers };
    const isResolve = target.startsWith(`${apiBase}/resolve?`);
    const isDecision = target.startsWith(`${apiBase}/resources/`) && target.includes("/decision?");
    if (!isResolve && !isDecision) return base(input, next);
    let res: Response;
    let text: string;
    try {
      res = await withDeadline(base(input, next), checkTimeoutMs);
      text = await withDeadline(res.text(), checkTimeoutMs);
    } catch (err) {
      cap.degraded = true;
      throw err;
    }
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    if (isDecision) {
      if (res.status === 404 && isObject(body) && body.error === "not_found") {
        cap.noRecord = true;
      } else if (!res.ok || !isObject(body)) {
        cap.degraded = true;
      } else {
        if (body.degraded === true) cap.degraded = true;
        cap.decision = body;
        if (expectInputShapeHash !== null && hashOf(body.inputShapeHash) !== expectInputShapeHash) {
          // The alternative's own decision no longer has the input shape the row promised. Stop before
          // pay() can sign: an unreadable decision is a refusal in payOrRefuse.
          cap.shapeChanged = true;
          return new Response("vet402 decision input shape changed", { status: 503 });
        }
      }
    } else if (!res.ok || !isObject(body)) {
      cap.degraded = true;
    }
    return new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers });
  };
}

/** Reason codes pay() returns when the seller sent no 402 and pay() did not reach vet402. */
const NO_402_REASONS = new Set(["no_payment_request", "seller_unreachable"]);

/**
 * The alternative's URL carrying the original URL's query. vet402 matched the two listings by input shape,
 * so the same query is the same request. A name the original sets replaces that name on the alternative,
 * and every other name the alternative already has stays. Both query strings are kept as written.
 */
function withOriginalQuery(alternativeUrl: string, originalUrl: string): string {
  const originalQuery = new URL(originalUrl).search.slice(1);
  if (originalQuery === "") return alternativeUrl;
  const a = new URL(alternativeUrl);
  const names = new Set(new URLSearchParams(originalQuery).keys());
  const kept = a.search
    .slice(1)
    .split("&")
    .filter((part) => {
      if (part === "") return false;
      const name = new URLSearchParams(part).keys().next().value;
      return name === undefined || !names.has(name);
    });
  const head = a.href.slice(0, a.href.length - a.search.length - a.hash.length);
  return `${head}?${[originalQuery, ...kept].join("&")}${a.hash}`;
}

/**
 * Reads vet402's decision for a URL whose seller sent no 402, so pay() never asked. The requests go through
 * the capturing fetch, which bounds them, renames the SDK and fills `cap` the same way it does inside pay().
 * Anything unreadable marks `cap.degraded`, and the caller then pays nothing more.
 */
async function readDecisionWithout402(
  fetchFn: typeof fetch,
  apiBase: string,
  resource: string,
  method: string,
  networkCaip: string,
  apiKey: string | undefined,
  cap: Capture,
): Promise<void> {
  const headers: Record<string, string> = { ...clientIdentityHeaders(), ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) };
  try {
    const r = await fetchFn(
      `${apiBase}/resolve?q=${encodeURIComponent(resource)}&method=${encodeURIComponent(method)}&network=${encodeURIComponent(networkCaip)}`,
      { headers },
    );
    let body: unknown = null;
    try {
      body = await r.json();
    } catch {
      body = null;
    }
    if (!r.ok || !isObject(body)) {
      cap.degraded = true;
      return;
    }
    const hit = isObject(body.resource) ? body.resource.resource_id : undefined;
    const resourceId = typeof hit === "string" && /^[0-9a-f]{64}$/.test(hit) ? hit : (await sha256Hex(`${method} ${resource}`)).slice(2);
    await fetchFn(
      `${apiBase}/resources/${resourceId}/decision?role=payer&network=${encodeURIComponent(networkCaip)}&url=${encodeURIComponent(resource)}`,
      { headers },
    );
  } catch {
    cap.degraded = true;
  }
}

function networkMatches(rowNetwork: string | null, network: keyof typeof CHAIN_PROFILES): boolean {
  if (rowNetwork === null) return true;
  const p = CHAIN_PROFILES[network];
  return rowNetwork === p.network || rowNetwork === p.v1Slug;
}

function candidateOf(row: DecisionAlternativeRow): Omit<SafePayCandidate, "notPaidBecause"> | null {
  if (typeof row.resourceUrl !== "string") return null;
  let u: URL;
  try {
    u = new URL(row.resourceUrl);
  } catch {
    return null;
  }
  if (u.protocol !== "https:") return null;
  return {
    host: typeof row.host === "string" ? row.host : u.host,
    resourceUrl: row.resourceUrl,
    network: typeof row.network === "string" ? row.network : null,
    deliveredCount: typeof row.deliveredCount === "number" ? row.deliveredCount : 0,
    lastDeliveredAt: typeof row.lastDeliveredAt === "string" ? row.lastDeliveredAt : "",
    inputShapeHash: hashOf(row.inputShapeHash),
  };
}

function refundText(r: { resource: string; amount: string | null; network: string | null; txHash: string | null; reason: string }): {
  subject: string;
  text: string;
} {
  const amountUsd = microsOfAmount(r.amount);
  const price = amountUsd === null ? "the requested amount" : `${(amountUsd / USDC_UNITS).toFixed(6)} USDC`;
  const lines = [
    `I paid ${price} for ${r.resource}${r.network ? ` on ${r.network}` : ""}.`,
    r.txHash ? `The payment transaction is ${r.txHash}.` : "The seller did not name a transaction for the payment.",
    `The paid answer did not arrive (${r.reason}).`,
    "Please send the answer or refund the payment to the paying address.",
    "The signed receipt and the 402 that asked for the payment are attached.",
  ];
  return { subject: `Refund request for ${r.resource}`, text: lines.join("\n") };
}

async function appendJsonl(path: string, row: unknown): Promise<void> {
  // node:fs is loaded only when a store is set, so browsers and edge runtimes can use safePay.
  const { appendFile, mkdir } = await import("node:fs/promises");
  const { dirname } = await import("node:path");
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, JSON.stringify(row) + "\n", "utf8");
}

function validateOptions(options: SafePayOptions): {
  maxMicros: number;
  maxAttempts: number;
  checkTimeoutMs: number;
  confirmations: number;
  confirmationTimeoutMs: number;
} {
  if (!options || options.account === undefined || options.account === null) throw new Error("invalid_payer: pass account");
  const maxUsd = options.maxUsd ?? DEFAULT_MAX_PER_TX_USD;
  if (typeof maxUsd !== "number" || !Number.isFinite(maxUsd) || maxUsd <= 0) throw new Error("invalid_max_usd: pass a positive number");
  const maxAttempts = options.maxAttempts ?? DEFAULT_SAFE_PAY_MAX_ATTEMPTS;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10) {
    throw new Error("invalid_max_attempts: pass an integer from 1 through 10");
  }
  const checkTimeoutMs = options.checkTimeoutMs ?? DEFAULT_SAFE_PAY_CHECK_TIMEOUT_MS;
  if (!Number.isInteger(checkTimeoutMs) || checkTimeoutMs < 1 || checkTimeoutMs > 2_147_483_647) {
    throw new Error("invalid_check_timeout_ms: pass an integer from 1 through 2147483647");
  }
  const fallback = options.fallback ?? "same-use";
  if (fallback !== "same-use" && fallback !== "off") throw new Error('invalid_fallback: pass "same-use" or "off"');
  const onDegraded = options.onDegraded ?? "stop";
  if (onDegraded !== "stop" && onDegraded !== "next") throw new Error('invalid_on_degraded: pass "stop" or "next"');
  const key = options.idempotencyKey;
  if (key !== undefined && (typeof key !== "string" || key.length < 1 || key.length > 512)) {
    throw new Error("invalid_idempotency_key: pass a string of 1 to 512 characters");
  }
  if (options.paymentJournal !== undefined) {
    const j = options.paymentJournal as Partial<SafePayJournal> | null;
    if (j === null || typeof j !== "object" || typeof j.get !== "function" || typeof j.put !== "function") {
      throw new Error("invalid_payment_journal: pass an object with get(key) and put(key, record)");
    }
    if (key === undefined) throw new Error("invalid_idempotency_key: paymentJournal needs idempotencyKey");
  }
  if (options.rpcUrl !== undefined) {
    let ok = false;
    try {
      const u = new URL(options.rpcUrl);
      ok = u.protocol === "https:" || u.protocol === "http:";
    } catch {
      ok = false;
    }
    if (!ok) throw new Error("invalid_rpc_url: pass an http(s) JSON-RPC URL");
  }
  const confirmations = options.confirmations ?? 0;
  if (!Number.isInteger(confirmations) || confirmations < 0 || confirmations > 1_000) {
    throw new Error("invalid_confirmations: pass an integer from 0 through 1000");
  }
  if (confirmations > 0 && options.rpcUrl === undefined) throw new Error("invalid_confirmations: confirmations above 0 needs rpcUrl");
  const confirmationTimeoutMs = options.confirmationTimeoutMs ?? DEFAULT_SAFE_PAY_CONFIRMATION_TIMEOUT_MS;
  if (!Number.isInteger(confirmationTimeoutMs) || confirmationTimeoutMs < 1 || confirmationTimeoutMs > 2_147_483_647) {
    throw new Error("invalid_confirmation_timeout_ms: pass an integer from 1 through 2147483647");
  }
  return { maxMicros: usdToMicrosFloor(maxUsd), maxAttempts, checkTimeoutMs, confirmations, confirmationTimeoutMs };
}

function authorizationNonce(result: PayResult): string | null {
  const authorization = result.receipt?.retry.authorization;
  if (authorization && authorization.nonce.length > 0) return authorization.nonce;
  const memo = result.receipt?.retry.svm?.memo;
  if (typeof memo === "string" && memo.length > 0) return memo;
  return null;
}

export async function safePay(url: string | URL, init: RequestInit | undefined, options: SafePayOptions): Promise<SafePayResult> {
  if (typeof url !== "string" && !(url instanceof URL)) {
    throw new Error("invalid_url: pass the URL as a string or URL, and put the method, headers and body in init");
  }
  const original = String(url);
  if (new URL(original).protocol !== "https:") throw new Error("invalid_url: the seller URL must use https");
  const { maxMicros, maxAttempts, checkTimeoutMs, confirmations, confirmationTimeoutMs } = validateOptions(options);
  const fallback = options.fallback ?? "same-use";
  const onDegraded = options.onDegraded ?? "stop";
  const network = options.network ?? "base";
  if (!Object.hasOwn(CHAIN_PROFILES, network)) throw new Error("invalid_network");
  const baseFetch = options.fetch ?? globalThis.fetch;
  const apiBase = (options.apiUrl ?? DEFAULT_API_URL).replace(/\/$/, "");
  const method = (init?.method ?? "GET").toUpperCase();

  const attempts: SafePayAttempt[] = [];
  const skipped: SafePayCandidate[] = [];
  /** `target` is the URL actually called: the row's resourceUrl with the original URL's query. */
  let queue: { c: Omit<SafePayCandidate, "notPaidBecause">; target: string }[] = [];
  let subjectHash: string | null = null;
  let spentMicros = 0;
  let reasonCodes: string[] = [];
  const extra: string[] = [];

  let status: SafePayStatus = "refused";
  let last: { result: PayResult; url: string; cap: Capture } | null = null;

  const { account: _account, maxUsd: _maxUsd, fetch: _fetch, fallback: _fb, maxAttempts: _ma, checkTimeoutMs: _ct,
    onDegraded: _od, receiptStore: _rs, onUndelivered: _ou, idempotencyKey: _ik, paymentJournal: _pj, rpcUrl: _ru,
    confirmations: _cf, confirmationTimeoutMs: _cft, ...payExtras } = options;

  // --- 0. An earlier call with the same idempotencyKey ---
  const idempotencyKey = options.idempotencyKey;
  const journal = idempotencyKey === undefined ? null : options.paymentJournal ?? defaultPaymentJournal;
  const rpc = options.rpcUrl === undefined ? null : rpcCaller(baseFetch, options.rpcUrl, checkTimeoutMs);
  let previousPayment: SafePayJournalRecord | null = null;
  const stopped = (s: SafePayStatus, codes: string[]): SafePayResult => ({
    status: s, finalUrl: null, response: null, attempts: [], alternatives: [], spentUsd: 0, delivery: null, receipt: null,
    refundRequest: null, reasonCodes: codes, receiptStoreError: null, previousPayment, confirmation: null,
  });
  if (journal !== null && idempotencyKey !== undefined) {
    let prev: unknown;
    try {
      prev = await journal.get(idempotencyKey);
    } catch {
      // A journal that cannot be read may hold a live authorization, so nothing is signed.
      return stopped("authorization_pending", ["journal_unreadable"]);
    }
    if (prev !== null && prev !== undefined) {
      previousPayment = prev as SafePayJournalRecord;
      const check = await checkJournalRecord(prev, { network, rpc });
      if (check.kind === "used") {
        if (check.txHash !== null && previousPayment.txHash !== check.txHash) previousPayment = { ...previousPayment, txHash: check.txHash };
        return stopped("already_paid", ["journal_authorization_used"]);
      }
      if (check.kind === "unexpired_unused") return stopped("authorization_pending", ["journal_authorization_unexpired"]);
      if (check.kind === "unverified") return stopped("authorization_pending", [check.reason]);
      extra.push("journal_previous_expired_unused");
    }
  }

  /** The URL pay() is calling now, written into the journal record. */
  let currentTarget = original;
  /** The record written for the authorization signed in this call, if any. */
  let signingRecord: SafePayJournalRecord | null = null;
  const payAccount: SafePayOptions["account"] =
    journal === null || idempotencyKey === undefined
      ? options.account
      : {
          ...options.account,
          address: options.account.address,
          signTypedData: async (typed) => {
            if (typed.primaryType === "TransferWithAuthorization") {
              const m = typed.message as Record<string, unknown>;
              const chainId = Number(typed.domain.chainId);
              const profile = Object.values(CHAIN_PROFILES).find((p) => p.chainId === chainId);
              const record: SafePayJournalRecord = {
                idempotencyKey,
                resource: currentTarget,
                network: profile?.network ?? `eip155:${chainId}`,
                chainId,
                payer: String(m.from),
                payTo: String(m.to),
                asset: String(typed.domain.verifyingContract),
                amount: String(m.value),
                nonce: String(m.nonce),
                validAfter: String(m.validAfter),
                validBefore: String(m.validBefore),
                recordedAt: new Date().toISOString(),
                state: "signing",
                txHash: null,
              };
              try {
                await journal.put(idempotencyKey, record);
              } catch (err) {
                // Not written means a retry could not find it, so the wallet is not asked to sign.
                throw new Error(`payment_journal_unwritable: ${err instanceof Error ? err.message : String(err)}`);
              }
              signingRecord = record;
            }
            return options.account.signTypedData(typed);
          },
        };

  const runOne = async (target: string, role: "original" | "alternative", expect: string | null) => {
    const cap: Capture = { degraded: false, noRecord: false, shapeChanged: false, decision: null, paymentRequired: null };
    const remaining = maxMicros - spentMicros;
    currentTarget = target;
    const result = await pay(target, init, {
      ...payExtras,
      account: payAccount,
      maxUsd: remaining / USDC_UNITS,
      fetch: capturingFetch(baseFetch, apiBase, target, checkTimeoutMs, expect, cap),
    });
    let signedMicros = 0;
    if (result.signed) {
      // Count what was signed. When the amount cannot be read, count the whole remaining budget.
      signedMicros = Math.min(microsOfAmount(result.receipt?.amount) ?? remaining, remaining);
      spentMicros += signedMicros;
    }
    const outcome: SafePayAttemptOutcome =
      result.status === "refused" && cap.shapeChanged ? "input_shape_changed"
      : result.status === "refused" && cap.degraded ? "degraded"
      : result.status;
    attempts.push({
      url: target,
      role,
      recommendation: result.recommendation,
      paid: result.status === "paid",
      signed: result.signed,
      nonce: authorizationNonce(result),
      txHash: result.txHash,
      amountUsd: signedMicros / USDC_UNITS,
      outcome,
      reasonCodes: result.reasonCodes,
    });
    reasonCodes = result.reasonCodes;
    last = { result, url: target, cap };
    return { result, cap, outcome };
  };

  // --- 1. The caller's URL ---
  const first = await runOne(original, "original", null);
  const firstRec = first.result.recommendation;
  const stoppedByVerdict =
    first.result.status === "refused" &&
    !first.result.signed &&
    !first.cap.degraded &&
    (first.cap.noRecord || firstRec === "WARN" || firstRec === "BLOCK");
  // The seller sent no 402 (an error status, or no answer), so pay() stopped before it asked vet402.
  // Nothing was signed, which is checked here before any alternative is considered.
  const sellerSentNo402 =
    first.result.status === "refused" &&
    !first.result.signed &&
    first.result.txHash === null &&
    !first.cap.degraded &&
    !first.cap.noRecord &&
    first.cap.decision === null &&
    first.result.reasonCodes.some((c) => NO_402_REASONS.has(c));

  const collectAlternatives = (decision: Record<string, unknown> | null) => {
    subjectHash = hashOf(decision?.inputShapeHash);
    const rows = Array.isArray(decision?.alternatives) ? (decision!.alternatives as unknown[]) : [];
    const seen = new Set<string>([original]);
    for (const raw of rows) {
      if (!isObject(raw)) continue;
      const c = candidateOf(raw as DecisionAlternativeRow);
      if (c === null) continue;
      const target = withOriginalQuery(c.resourceUrl, original);
      if (seen.has(c.resourceUrl) || seen.has(target)) continue;
      seen.add(c.resourceUrl);
      seen.add(target);
      if (fallback === "off") skipped.push({ ...c, notPaidBecause: "not_tried" });
      else if (!networkMatches(c.network, network)) skipped.push({ ...c, notPaidBecause: "network_differs" });
      else if (subjectHash === null || c.inputShapeHash === null) skipped.push({ ...c, notPaidBecause: "input_shape_unknown" });
      else if (c.inputShapeHash !== subjectHash) skipped.push({ ...c, notPaidBecause: "input_shape_differs" });
      else queue.push({ c, target });
    }
  };

  if (first.outcome === "degraded") {
    status = "degraded";
  } else if (first.result.status !== "refused" || first.result.signed) {
    status = first.result.status;
  } else if (stoppedByVerdict) {
    collectAlternatives(first.cap.decision);
  } else if (sellerSentNo402) {
    const cap: Capture = { degraded: false, noRecord: false, shapeChanged: false, decision: null, paymentRequired: null };
    await readDecisionWithout402(
      capturingFetch(baseFetch, apiBase, original, checkTimeoutMs, null, cap),
      apiBase,
      original,
      method,
      CHAIN_PROFILES[network].network,
      options.apiKey,
      cap,
    );
    if (cap.degraded) {
      // vet402 could not be read, so no alternative is paid (fail-closed). The status stays "refused".
      extra.push("alternatives_unreadable");
    } else {
      const rec = typeof cap.decision?.recommendation === "string" ? cap.decision.recommendation : null;
      attempts[0].recommendation = rec;
      if (cap.noRecord || rec === "WARN" || rec === "BLOCK") collectAlternatives(cap.decision);
    }
  }

  // --- 2. Alternatives with the same input shape, in vet402's order ---
  if (status === "refused" && fallback === "same-use") {
    while (queue.length > 0) {
      if (attempts.length >= maxAttempts) {
        extra.push("max_attempts");
        break;
      }
      if (maxMicros - spentMicros <= 0) {
        extra.push("budget_exhausted");
        break;
      }
      const next = queue.shift()!;
      const r = await runOne(next.target, "alternative", subjectHash);
      if (r.result.status === "paid" || r.result.status === "no_payment_required" || r.result.signed) {
        status = r.result.status;
        break;
      }
      if (r.outcome === "degraded" && onDegraded === "stop") {
        status = "degraded";
        break;
      }
      // Refused with nothing signed: safe to try the next one.
    }
    for (const { c } of queue) skipped.push({ ...c, notPaidBecause: "not_tried" });
    queue = [];
  }

  // --- 3. After the payment: delivery, receipt, refund request ---
  const done = last as { result: PayResult; url: string; cap: Capture } | null;
  let response: Response | null = null;
  let finalUrl: string | null = null;
  let delivery: SafePayDelivery | null = null;
  let receipt: SafePayReceipt | null = null;
  let refundRequest: SafePayRefundRequest | null = null;
  let receiptStoreError: string | null = null;

  if (done !== null && (done.result.status !== "refused" || done.result.signed)) {
    const pr = done.result;
    let bodyBytes: Uint8Array | null = null;
    if (pr.response !== null) {
      try {
        bodyBytes = new Uint8Array(await pr.response.arrayBuffer());
      } catch {
        bodyBytes = new Uint8Array(0);
      }
      response = new Response(bodyBytes.byteLength === 0 && (pr.response.status === 204 || pr.response.status === 304) ? null : (bodyBytes as unknown as BodyInit), {
        status: pr.response.status,
        statusText: pr.response.statusText,
        headers: pr.response.headers,
      });
      finalUrl = done.url;
    }
    const challenge = decodePaymentRequired(done.cap.paymentRequired);
    const declared = readDeclaredOutput(challenge, pr.receipt?.payTo ?? null);
    delivery = judgeDelivery(
      pr.response === null ? null : { status: pr.response.status, contentType: pr.response.headers.get("content-type"), body: bodyBytes ?? new Uint8Array(0) },
      declared,
    );
    const bodySha256 = bodyBytes !== null && bodyBytes.byteLength > 0 ? await sha256Hex(bodyBytes) : null;

    if (pr.signed) {
      const challengeSha256 = done.cap.paymentRequired === null ? ZERO_BYTES32 : await sha256Hex(done.cap.paymentRequired);
      const payer = typeof options.account.address === "string" ? options.account.address : "";
      const message = {
        resource: done.url,
        method,
        network: pr.receipt?.network ?? CHAIN_PROFILES[network].network,
        asset: pr.receipt?.asset ?? "",
        payTo: pr.receipt?.payTo ?? "",
        amount: pr.receipt?.amount ?? "",
        payer,
        txHash: pr.txHash ?? "",
        challengeSha256,
        responseStatus: pr.response?.status ?? 0,
        bodySha256: bodySha256 ?? ZERO_BYTES32,
        verdict: pr.recommendation ?? "",
        delivered: delivery.delivered,
        issuedAt: Math.floor(Date.now() / 1000),
      };
      // A payer that is not an EVM address cannot sign this typed data, so it gets the unsigned copy.
      receipt = await signSafePayReceipt(/^0x[0-9a-fA-F]{40}$/.test(payer) ? options.account : {}, message, done.cap.paymentRequired);
      if (options.receiptStore !== undefined) {
        try {
          await appendJsonl(options.receiptStore, receipt);
        } catch (err) {
          receiptStoreError = err instanceof Error ? err.message : String(err);
        }
      }
      if (!delivery.delivered) {
        const words = refundText({ resource: done.url, amount: pr.receipt?.amount ?? null, network: pr.receipt?.network ?? null, txHash: pr.txHash, reason: delivery.reason });
        refundRequest = {
          resource: done.url,
          payTo: pr.receipt?.payTo ?? null,
          network: pr.receipt?.network ?? null,
          amount: pr.receipt?.amount ?? null,
          txHash: pr.txHash,
          reason: delivery.reason,
          ...words,
          evidence: { receipt, paymentRequired: done.cap.paymentRequired, responseStatus: pr.response?.status ?? null, bodySha256 },
        };
        if (options.onUndelivered) {
          try {
            await options.onUndelivered(refundRequest);
          } catch {
            extra.push("on_undelivered_threw");
          }
        }
      }
    }
  }

  // --- 4. Journal update and the block wait ---
  const written = signingRecord as SafePayJournalRecord | null;
  if (journal !== null && idempotencyKey !== undefined && written !== null && done !== null && done.result.signed) {
    try {
      await journal.put(idempotencyKey, { ...written, state: done.result.status === "paid" ? "paid" : "failed", txHash: done.result.txHash });
    } catch {
      extra.push("journal_update_failed");
    }
  }

  let confirmation: SafePayConfirmation | null = null;
  if (confirmations > 0 && rpc !== null && done !== null && done.result.status === "paid" && done.result.txHash !== null) {
    const auth = done.result.receipt?.retry?.authorization ?? null;
    confirmation = await waitForConfirmations({
      rpc,
      txHash: done.result.txHash,
      required: confirmations,
      timeoutMs: confirmationTimeoutMs,
      authorization:
        auth === null
          ? null
          : { asset: done.result.receipt?.asset ?? CHAIN_PROFILES[network].asset, payer: auth.from, nonce: auth.nonce },
    });
    if (!confirmation.confirmed) extra.push(`confirmation_${confirmation.reason}`);
  }

  return {
    status,
    finalUrl,
    response,
    attempts,
    alternatives: skipped,
    spentUsd: spentMicros / USDC_UNITS,
    delivery,
    receipt,
    refundRequest,
    reasonCodes: [...reasonCodes, ...extra],
    receiptStoreError,
    previousPayment,
    confirmation,
  };
}

export class SafePayError extends Error {
  readonly result: SafePayResult;

  constructor(result: SafePayResult) {
    super(`vet402 safePay ${result.status}: ${result.reasonCodes.join(", ") || "no answer"}`);
    this.name = "SafePayError";
    this.result = result;
  }
}

/**
 * Returns a function with the same call shape as fetch, the way x402's `wrapFetchWithPayment(fetch, account)`
 * does. Each call runs safePay() for that URL. It resolves with the answer when one arrived (paid or free)
 * and throws {@link SafePayError} with the full result on `.result` otherwise. `onResult` sees every result.
 */
export function wrapFetchWithSafePay(
  fetchImpl: typeof fetch,
  account: SafePayOptions["account"],
  options: Omit<SafePayOptions, "account" | "fetch"> & { onResult?: (result: SafePayResult) => void } = {},
): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  const { onResult, ...rest } = options;
  return async (input, init) => {
    const args = await toPayArgs(input, init);
    const result = await safePay(args.url, args.init, { ...rest, account, fetch: fetchImpl });
    onResult?.(result);
    if (result.response !== null && (result.status === "paid" || result.status === "no_payment_required")) return result.response;
    throw new SafePayError(result);
  };
}
