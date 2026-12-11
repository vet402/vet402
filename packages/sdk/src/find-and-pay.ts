/**
 * findAndPay(source, init, options): pay down vet402's free find list until an answer arrives.
 *
 * `GET /api/v1/find` takes either `q` (the job text) or `url` (the URL the job started from), never both,
 * and it does not ask for payment. The rows come back in vet402's order.
 *
 * Each row is one `safePay` call with `fallback: "off"` and `maxAttempts: 1`. That keeps the check `safePay`
 * already runs before it signs, and it does not start `safePay`'s own alternative list. `safePay` stops once
 * a payment is signed, including when the body never arrives. This function is what moves to the next row.
 *
 * A row vet402 stops (nothing signed) is skipped. A row that was paid and did not deliver is kept, with the
 * transaction and the response, and the next row is tried. The same row is not paid twice. `maxUsd` is the
 * total signed in this call. `maxCandidates` is how many rows may be tried. Defaults are 1 USD and 2 rows.
 *
 * `safePay`, `pay` and `payChecked` are not changed.
 */
import { DEFAULT_API_URL } from "./index.js";
import { DEFAULT_MAX_PER_TX_USD } from "./pay-or-refuse.js";
import { DEFAULT_SAFE_PAY_CHECK_TIMEOUT_MS, safePay, type SafePayOptions, type SafePayResult } from "./safe-pay.js";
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
};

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

export type FindAndPayStatus = "paid" | "no_payment_required" | "failed" | "refused";

export type FindAndPayResult = {
  /**
   * "paid": a row was paid and the answer arrived, and the seller confirmed settlement.
   * "no_payment_required": a row answered with a body and did not ask for payment.
   * "failed": a payment was signed and no confirmed answer arrived, or a body arrived without a confirmed settlement. In the second case `response` is set and no later row is tried.
   * "refused": nothing was signed and no answer arrived.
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
};

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** The largest whole number of micro-USD that still fits under `usd`. Same rule as `safePay`. */
function usdToMicrosFloor(usd: number): number {
  let m = Math.floor(usd * USDC_UNITS);
  while ((m + 1) / USDC_UNITS <= usd) m += 1;
  while (m > 0 && m / USDC_UNITS > usd) m -= 1;
  return m;
}

/** https URL with the fragment removed, so a second copy of the same row is not paid. */
function candidateKey(raw: string): string | null {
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

function readSource(source: FindAndPaySource): { kind: "q"; value: string } | { kind: "url"; value: string } {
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
  return { maxMicros: usdToMicrosFloor(maxUsd), maxCandidates, checkTimeoutMs };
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
  const query = readSource(source);
  const { maxMicros, maxCandidates, checkTimeoutMs } = validate(options);
  const fetchFn = options.fetch ?? globalThis.fetch;
  const apiBase = (options.apiUrl ?? DEFAULT_API_URL).replace(/\/$/, "");
  const params = new URLSearchParams();
  params.set(query.kind, query.value);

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
    fetch: fetchFn,
    checkTimeoutMs,
  };

  for (const url of selected) {
    if (spentMicros >= maxMicros) {
      extra.push("budget_exhausted");
      break;
    }
    const remaining = maxMicros - spentMicros;
    const result = await safePay(url, init, {
      ...payThrough,
      account: options.account,
      maxUsd: remaining / USDC_UNITS,
      maxAttempts: 1,
      fallback: "off",
    });
    const added = signedMicrosOf(result);
    if (added > 0) spentMicros += added;

    const bodyArrived = result.delivery?.delivered === true && result.response !== null;
    if (bodyArrived) {
      // A body is the answer, so no later row is paid. "paid" is only a confirmed settlement.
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
      };
    }

    if (added > 0) {
      const signed = [...result.attempts].reverse().find((a) => a.signed);
      undelivered.push({
        url,
        txHash: signed?.txHash ?? result.refundRequest?.txHash ?? null,
        response: result.response,
        receipt: result.receipt,
        amountUsd: added / USDC_UNITS,
        reason: result.delivery?.reason ?? "undelivered",
      });
    }
  }

  return {
    status: undelivered.length > 0 ? "failed" : "refused",
    finalUrl: null,
    response: null,
    receipt: null,
    undelivered,
    spentUsd: spentMicros / USDC_UNITS,
    reasonCodes: extra,
  };
}
