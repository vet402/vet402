/**
 * quoteFindAndBuy / buyFindAndBuy: vet402 find with a quote step, then at most one signed payment per job.
 * GET, no request body, Base USDC only. Buy requires a working spend ledger.
 */
import { DEFAULT_API_URL } from "./index.js";
import type { BalanceShortfall } from "./wallet-balance.js";
import {
  findBuyJobKeySha256,
  jobFingerprintFromKey,
  normalizeFindBuySource,
  type FindBuySource,
} from "./find-buy-job.js";
import {
  amountUsdToMicrosExact,
  maxUsdForMicrosCap,
  resolveMaxPerTxUsd,
  usdToMicrosFloor,
} from "./find-buy-ceiling.js";
import { readFindBuyQuoteLedger } from "./find-buy-ledger-gate.js";
import type { SafePayAttempt, SafePayCandidate, SafePayRefundRequest, SafePayResult } from "./safe-pay.js";
import { checkVet402Resource } from "./vet402-resource-check.js";
import { probeSellerQuote402 } from "./find-buy-quote-probe.js";
import {
  createFindBuyQuoteStore,
  QUOTE_TTL_MS,
  quoteMatchesJob,
  validateQuoteId,
  type FindBuyQuoteFile,
  type FindBuyQuoteStore,
} from "./file-find-buy-quote-store.js";
import {
  isSpendRowPending,
  parseSpendLedgerFile,
  SpendLedgerRefusal,
  spendLedgerCallStart,
  type SpendLedger,
  type SpendLedgerCallStart,
  type SpendLedgerRow,
} from "./spend-ledger.js";
import { LEDGER_BASENAME } from "./file-spend-ledger.js";
import type { SessionSpendReserve } from "./session-spend-reserve.js";
import { DEFAULT_SAFE_PAY_CHECK_TIMEOUT_MS, safePay, type SafePayOptions } from "./safe-pay.js";
import { CHAIN_PROFILES, profileForCaip2 } from "./chain-profile.js";
import { answerNotDeliveredCodes, callRpcUrl, journalRecordFromSpendLedgerRow, reconcileSpendLedgerRow, reportLedgerJob, type PaymentRpcUrls } from "./payment-guard.js";
import {
  findBuyCandidates,
  MAX_FIND_BUY_CANDIDATES,
  type FindLeftOut,
} from "./find-buy-candidates.js";

const MAX_CANDIDATES = MAX_FIND_BUY_CANDIDATES;
const BASE_PROFILE = CHAIN_PROFILES.base;

export type FindAndBuyQuoteOptions = {
  account: SafePayOptions["account"];
  spendDir: string;
  maxUsd?: number;
  maxPerTxCeilingUsd?: number;
  maxCandidates?: number;
  apiUrl?: string;
  fetch?: typeof fetch;
  checkTimeoutMs?: number;
  apiKey?: string;
  allowWarn?: boolean;
  allowUnknown?: boolean;
};

export type FindAndBuyEvidence = {
  url: string;
  nonce: string | null;
  txHash: string | null;
  response: { status: number | null; contentType: string | null; deliveryReason: string };
};

export type FindAndBuyUndelivered = {
  url: string;
  amount_usd: number;
  reason: string;
};

export type FindAndBuyQuoteSelected = {
  url: string;
  host: string;
  amountUsd: number;
  amountMicros: string;
  payTo: string;
  network: string;
  asset: string;
};

export type FindAndBuyQuoteResult = {
  quoteId: string;
  jobFingerprint: string;
  selected: FindAndBuyQuoteSelected | null;
  alternatives: { url: string; host: string; quoteStatus: string }[];
  expiresAt: string;
  protectRefund: "unknown" | "available" | "none";
  reasonCodes: string[];
  leftOut?: FindLeftOut;
};

export type FindAndBuyOptions = {
  account: SafePayOptions["account"];
  spendDir: string;
  spendLedger: SpendLedger;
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
  quoteId?: string;
  maxUsd?: number;
  maxPerTxCeilingUsd?: number;
  sessionSpend?: SessionSpendReserve;
  apiUrl?: string;
  fetch?: typeof fetch;
  checkTimeoutMs?: number;
  apiKey?: string;
  allowWarn?: boolean;
  rpcUrl?: string | null;
  /** JSON-RPC URL per chain, for earlier payments of the same request on another chain. Default: their public RPC. Not read when `rpcUrl` is null. */
  rpcUrls?: PaymentRpcUrls;
  /** When true, delivery keeps the job held until {@link acknowledgePayment} (callers like MCP pass this explicitly). */
  holdUntilAcknowledged?: boolean;
};

export type FindAndBuyResult = {
  status: string;
  finalUrl: string | null;
  spentUsd: number;
  reasonCodes: string[];
  paymentState: "not_paid" | "may_have_paid" | "paid";
  quoteBound: boolean;
  response: Response | null;
  attempts: SafePayAttempt[];
  alternatives?: SafePayCandidate[];
  delivery?: SafePayResult["delivery"];
  receipt?: SafePayResult["receipt"];
  refundRequest?: SafePayRefundRequest | null;
  evidence?: FindAndBuyEvidence | null;
  undelivered?: FindAndBuyUndelivered[];
  spend_rule?: string;
  spend_rule_cap_usd?: number;
  spend_ledger_busy_files?: string[];
  /** Set with `payer_insufficient_balance`: what the wallet holds and what the payment needs. */
  balance_shortfall?: BalanceShortfall;
  x402_accept?: SafePayResult["x402_accept"];
  approval_hold_facts?: SafePayResult["approval_hold_facts"];
  protectRefund?: FindAndBuyQuoteResult["protectRefund"];
  leftOut?: FindLeftOut;
  /** The payment that stopped this call. Set when `reasonCodes` names an earlier payment and its record is known. */
  previousPayment?: SafePayResult["previousPayment"];
};

/** Quote-bound buys surface one quote refusal even when safePay also named no_eligible_accept. */
function quoteBoundReasonCodes(quoteBound: boolean, reasonCodes: string[]): string[] {
  if (!quoteBound) return reasonCodes;
  const quoteOnly = ["quote_stale", "quote_exceeded", "quote_expired", "previous_payment_pending"] as const;
  for (const code of quoteOnly) {
    if (reasonCodes.includes(code)) return [code];
  }
  return reasonCodes;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

function microsToUsdDisplay(micros: string): number {
  return Number(BigInt(micros)) / 1_000_000;
}

/** An earlier payment for the same job stopped this call. The reason decides what is said about the money. */
function stoppedByEarlierPayment(
  reason: "previous_payment_pending" | "previous_payment_settled",
  row: SpendLedgerRow,
  finalUrl: string,
): FindAndBuyResult {
  return {
    status: "paid_outcome_unknown",
    finalUrl,
    spentUsd: 0,
    reasonCodes: [reason, ...(reason === "previous_payment_settled" ? answerNotDeliveredCodes(row) : [])],
    paymentState: reason === "previous_payment_settled" ? "paid" : "may_have_paid",
    quoteBound: true,
    response: null,
    attempts: [],
    previousPayment: journalRecordFromSpendLedgerRow(row, profileForCaip2(row.network) ?? BASE_PROFILE),
  };
}

/** Pending rows of one job that one call reads on the chain. */
const MAX_ROWS_READ = 5;

/** What the ledger says about a quote, after the chain was read for each payment of the job whose result is unclear. */
async function quoteLedgerStop(
  options: FindAndBuyOptions,
  fetchFn: typeof fetch,
  quote: { jobKey: string; createdAtMs: number; url: string },
): Promise<FindAndBuyResult | null> {
  const read = () => readFindBuyQuoteLedger(options.spendDir, quote.jobKey, quote.createdAtMs);
  let seen = await read();
  for (let i = 0; i < MAX_ROWS_READ && seen.gate === "blocked_pending" && seen.row !== null; i += 1) {
    const corrected = await reconcileSpendLedgerRow({
      ledger: options.spendLedger,
      row: seen.row,
      profile: BASE_PROFILE,
      rpcUrl: callRpcUrl(BASE_PROFILE.name, options.rpcUrl, options.rpcUrls),
      rpcUrls: options.rpcUrls,
      fetch: fetchFn,
    });
    if (!corrected) break;
    seen = await read();
  }
  if (seen.gate === "allowed") return null;
  if (seen.gate === "unreadable" || seen.row === null) return refuseBuy(["spend_ledger_unreadable"], true);
  if (seen.gate === "blocked_pending") return stoppedByEarlierPayment("previous_payment_pending", seen.row, quote.url);
  // Paid and answered: the job is done, so only the quote is old. Paid, and the answer is missing or waits for its
  // acknowledgement: that payment is the news.
  if (seen.row.delivered === false || seen.row.answerPending === true) return stoppedByEarlierPayment("previous_payment_settled", seen.row, quote.url);
  return refuseBuy(["quote_stale"], true);
}

function refuseBuy(
  codes: string[],
  quoteBound = false,
  extra: { leftOut?: FindLeftOut } = {},
): FindAndBuyResult {
  return {
    status: "refused",
    finalUrl: null,
    spentUsd: 0,
    reasonCodes: codes,
    paymentState: "not_paid",
    quoteBound,
    response: null,
    attempts: [],
    ...(extra.leftOut === undefined ? {} : { leftOut: extra.leftOut }),
  };
}

function signedSafePayAttempt(result: SafePayResult): SafePayAttempt | undefined {
  return [...result.attempts].reverse().find((attempt) => attempt.signed);
}

function safePayFieldsForFindBuy(url: string, result: SafePayResult): Omit<
  FindAndBuyResult,
  | "status"
  | "finalUrl"
  | "spentUsd"
  | "reasonCodes"
  | "paymentState"
  | "quoteBound"
  | "response"
> {
  const signed = signedSafePayAttempt(result);
  const undelivered: FindAndBuyUndelivered[] = [];
  if (signed && result.delivery?.delivered === false) {
    undelivered.push({
      url,
      amount_usd: result.spentUsd,
      reason: result.delivery.reason ?? "undelivered",
    });
  }
  return {
    attempts: result.attempts,
    alternatives: result.alternatives,
    delivery: result.delivery,
    receipt: result.receipt,
    refundRequest: result.refundRequest,
    evidence: signed
      ? {
          url,
          nonce: signed.nonce ?? null,
          txHash: signed.txHash ?? null,
          response: {
            status: result.response?.status ?? null,
            contentType: result.response?.headers.get("content-type") ?? null,
            deliveryReason: result.delivery?.reason ?? "no_response",
          },
        }
      : null,
    undelivered,
    ...(result.spend_rule !== undefined ? { spend_rule: result.spend_rule } : {}),
    ...(result.spend_rule_cap_usd !== undefined ? { spend_rule_cap_usd: result.spend_rule_cap_usd } : {}),
    ...(result.spend_ledger_busy_files !== undefined ? { spend_ledger_busy_files: result.spend_ledger_busy_files } : {}),
    ...(result.balance_shortfall !== undefined ? { balance_shortfall: result.balance_shortfall } : {}),
    ...(result.x402_accept !== undefined ? { x402_accept: result.x402_accept } : {}),
    ...(result.approval_hold_facts !== undefined ? { approval_hold_facts: result.approval_hold_facts } : {}),
  };
}

async function quotePolicyRefusal(
  url: string,
  fetchFn: typeof fetch,
  apiBase: string,
  apiKey: string | undefined,
  allowWarn: boolean | undefined,
  allowUnknown: boolean | undefined,
): Promise<string | null> {
  const check = await checkVet402Resource(url, {
    fetch: fetchFn,
    apiBase,
    method: "GET",
    network: BASE_PROFILE.network,
    ...(apiKey === undefined ? {} : { apiKey }),
  });
  if (check.recommendation === "ALLOW") return null;
  if (check.recommendation === "WARN") {
    return allowWarn === true ? null : "payee_recommendation_not_allow";
  }
  if (check.recommendation === "BLOCK") return "payee_recommendation_block";
  if (check.verdict === "unlisted") {
    return allowUnknown === true ? null : "resource_uncatalogued";
  }
  if (check.reasonCode === "keyless_daily_limit" || check.reasonCode === "rate_limited") {
    return check.reasonCode;
  }
  if (check.blockedByPolicy || check.verdict === "unavailable") return "evidence_unavailable";
  return allowUnknown === true ? null : "resource_uncatalogued";
}

function quoteFailureReasons(alternatives: FindAndBuyQuoteResult["alternatives"]): string[] {
  if (alternatives.length === 0) return ["find_empty"];
  const codes = new Set<string>();
  for (const alt of alternatives) {
    if (alt.quoteStatus === "skipped_cap") codes.add("skipped_cap");
    else if (alt.quoteStatus === "unreadable") codes.add("find_probe_unreadable");
    else if (alt.quoteStatus === "unsupported") codes.add("find_probe_unsupported");
    else codes.add(alt.quoteStatus);
  }
  return [...codes];
}

function sourceRefusal(err: unknown): FindAndBuyResult {
  const msg = err instanceof Error ? err.message : "";
  if (msg.startsWith("invalid_url")) return refuseBuy(["invalid_url"]);
  return refuseBuy(["invalid_query"]);
}

function acceptIsBaseUsdc(accept: { network: string; asset: string }): boolean {
  return accept.network === BASE_PROFILE.network && accept.asset.toLowerCase() === BASE_PROFILE.asset.toLowerCase();
}

function baseUsdcQuotedCap(maxMicros: bigint): NonNullable<SafePayOptions["quotedAccept"]> {
  return {
    network: BASE_PROFILE.network,
    asset: BASE_PROFILE.asset,
    maxAmountMicros: String(maxMicros),
  };
}

function spentMicrosFromPay(result: SafePayResult): bigint {
  let sum = 0n;
  for (const a of result.attempts) {
    if (!a.signed) continue;
    const micros = amountUsdToMicrosExact(a.amountUsd);
    if (micros !== null) sum += micros;
  }
  if (sum > 0n) return sum;
  const exact = amountUsdToMicrosExact(result.spentUsd);
  return exact ?? 0n;
}

function anyPayAttemptSigned(result: SafePayResult): boolean {
  return result.attempts.some((a) => a.signed);
}

function payResultForSigningUrl(
  result: SafePayResult | null,
  signingUrl: string | null,
): SafePayResult | null {
  if (result === null || signingUrl === null) return null;
  if (result.attempts.some((a) => a.url === signingUrl)) return result;
  return null;
}

/** Signed on chain but micro-USD spend cannot be derived from safePay attempts or spentUsd. */
function signedSpendMicrosUnknown(result: SafePayResult): boolean {
  if (!anyPayAttemptSigned(result)) return false;
  for (const a of result.attempts) {
    if (!a.signed) continue;
    if (amountUsdToMicrosExact(a.amountUsd) === null) return true;
  }
  if (result.spentUsd > 0 && amountUsdToMicrosExact(result.spentUsd) === null) return true;
  return false;
}

export function signingStartedButPayUnconfirmed(
  paymentSigningStarted: boolean,
  result: SafePayResult,
  signedAfterPay: boolean,
): boolean {
  if (!paymentSigningStarted) return false;
  if (signedAfterPay || anyPayAttemptSigned(result)) return false;
  return result.paymentState === "not_paid";
}

/** Maps one safePay result to a find-and-buy buy outcome and releases session budget when safe. */
export function resolveFindBuyPayFinish(input: {
  result: SafePayResult;
  signedAfterPay: boolean;
  paymentSigningStarted: boolean;
  quoteBound: boolean;
  releaseSession: (spentMicros?: bigint) => void;
  /** When false, session budget stays reserved (e.g. before trying the next find candidate). */
  releaseSessionBudget?: boolean;
  /** Seller URL used for evidence when `result.finalUrl` is empty. */
  sellerUrl?: string;
}): FindAndBuyResult {
  const {
    result,
    signedAfterPay,
    paymentSigningStarted,
    quoteBound,
    releaseSession,
    releaseSessionBudget = true,
    sellerUrl = "",
  } = input;
  const evidenceUrl = result.finalUrl ?? (sellerUrl !== "" ? sellerUrl : "");
  const extras =
    evidenceUrl !== "" ? safePayFieldsForFindBuy(evidenceUrl, result) : { attempts: result.attempts };
  const attemptSigned = anyPayAttemptSigned(result);
  const signed = signedAfterPay || attemptSigned;
  const ambiguous = signingStartedButPayUnconfirmed(paymentSigningStarted, result, signedAfterPay);

  if (ambiguous) {
    const reasonCodes = result.reasonCodes.length > 0 ? result.reasonCodes : ["settle_failed"];
    const paymentState = "may_have_paid" as const;
    if (result.status === "no_payment_required") {
      return {
        status: "no_payment_required",
        finalUrl: result.finalUrl,
        spentUsd: result.spentUsd,
        reasonCodes,
        paymentState,
        quoteBound,
        response: result.response,
        ...extras,
      };
    }
    const stop = result.status === "paid" ? "paid" : "paid_outcome_unknown";
    return {
      status: stop,
      finalUrl: result.finalUrl,
      spentUsd: result.spentUsd,
      reasonCodes,
      paymentState,
      quoteBound,
      response: result.response,
      ...extras,
    };
  }

  if (releaseSessionBudget) {
    const signingStartedUnmeasured = paymentSigningStarted && spentMicrosFromPay(result) === 0n;
    if (signingStartedUnmeasured || (signed && signedSpendMicrosUnknown(result))) {
      // Keep the session reservation: signing started and the spend cannot be measured in micros.
    } else if (!signed && result.paymentState === "not_paid" && !attemptSigned) {
      releaseSession(0n);
    } else {
      releaseSession(spentMicrosFromPay(result));
    }
  }

  if (!signed && result.status === "no_payment_required") {
    const paymentState = paymentSigningStarted
      ? (result.paymentState === "not_paid" ? "may_have_paid" : result.paymentState)
      : "not_paid";
    return {
      status: "no_payment_required",
      finalUrl: result.finalUrl,
      spentUsd: paymentSigningStarted ? result.spentUsd : 0,
      reasonCodes: result.reasonCodes,
      paymentState,
      quoteBound,
      response: result.response,
      ...extras,
    };
  }
  if (!signed) {
    const reasonCodes = quoteBoundReasonCodes(quoteBound, result.reasonCodes);
    if (result.paymentState !== "not_paid") {
      const paymentState = result.paymentState;
      const stop = result.status === "paid" ? "paid" : "paid_outcome_unknown";
      return {
        status: stop,
        finalUrl: result.finalUrl,
        spentUsd: result.spentUsd,
        reasonCodes,
        paymentState,
        quoteBound,
        response: result.response,
        ...extras,
        ...(result.previousPayment === null ? {} : { previousPayment: result.previousPayment }),
      };
    }
    return {
      status: "refused",
      finalUrl: null,
      spentUsd: 0,
      reasonCodes,
      paymentState: result.paymentState,
      quoteBound,
      response: null,
      attempts: result.attempts,
      ...(result.spend_rule !== undefined ? { spend_rule: result.spend_rule } : {}),
      ...(result.spend_rule_cap_usd !== undefined ? { spend_rule_cap_usd: result.spend_rule_cap_usd } : {}),
      ...(result.spend_ledger_busy_files !== undefined ? { spend_ledger_busy_files: result.spend_ledger_busy_files } : {}),
      ...(result.balance_shortfall !== undefined ? { balance_shortfall: result.balance_shortfall } : {}),
      ...(result.x402_accept !== undefined ? { x402_accept: result.x402_accept } : {}),
      ...(result.approval_hold_facts !== undefined ? { approval_hold_facts: result.approval_hold_facts } : {}),
    };
  }
  const paymentState =
    result.paymentState === "not_paid" ? "may_have_paid" : result.paymentState;
  if (result.status === "no_payment_required") {
    return {
      status: "no_payment_required",
      finalUrl: result.finalUrl,
      spentUsd: result.spentUsd,
      reasonCodes: result.reasonCodes,
      paymentState,
      quoteBound,
      response: result.response,
      ...extras,
    };
  }
  const stop = result.status === "paid" ? "paid" : "paid_outcome_unknown";
  return {
    status: stop,
    finalUrl: result.finalUrl,
    spentUsd: result.spentUsd,
    reasonCodes: result.reasonCodes,
    paymentState,
    quoteBound,
    response: result.response,
    ...extras,
  };
}

const FIND_BUY_PAY_ERROR = Symbol("findBuyPayError");

type FindBuyPayErrorKind = "find" | "seller" | "ledger";

export function findBuyPayError(kind: FindBuyPayErrorKind, cause: unknown): Error {
  const e = new Error("find_buy_pay", { cause });
  Object.assign(e, { [FIND_BUY_PAY_ERROR]: kind });
  return e;
}

function findBuyPayErrorKind(error: unknown): FindBuyPayErrorKind | null {
  if (typeof error !== "object" || error === null) return null;
  const kind = (error as Record<symbol, unknown>)[FIND_BUY_PAY_ERROR];
  return kind === "find" || kind === "seller" || kind === "ledger" ? kind : null;
}

function isSpendLedgerFailure(error: unknown): boolean {
  if (error instanceof SpendLedgerRefusal) return true;
  if (error instanceof Error && error.cause !== undefined) return isSpendLedgerFailure(error.cause);
  return false;
}

const SELLER_PAY_COMM_ERRNO = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EPIPE",
  "ENETUNREACH",
  "EHOSTUNREACH",
]);

/** Fetch to the seller failed or timed out. Other errors (e.g. TypeError) are not seller communication. */
export function isSellerPayCommunicationFailure(error: unknown): boolean {
  if (error instanceof DOMException) {
    return error.name === "TimeoutError" || error.name === "AbortError";
  }
  const code = (error as NodeJS.ErrnoException).code;
  if (typeof code === "string" && SELLER_PAY_COMM_ERRNO.has(code)) return true;
  if (error instanceof Error && error.cause !== undefined) {
    return isSellerPayCommunicationFailure(error.cause);
  }
  return false;
}

function safePayExceptionKind(error: unknown): FindBuyPayErrorKind | null {
  const tagged = findBuyPayErrorKind(error);
  if (tagged !== null) return tagged;
  if (isSpendLedgerFailure(error)) return "ledger";
  if (isSellerPayCommunicationFailure(error)) return "seller";
  return null;
}

type JobLedgerRemainCheck = false | "pending" | "unreadable";

async function jobLedgerReservationCheck(spendDir: string, jobKey: string): Promise<JobLedgerRemainCheck> {
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  try {
    const text = await fs.readFile(path.join(spendDir, LEDGER_BASENAME), "utf8");
    const file = parseSpendLedgerFile(JSON.parse(text));
    if (file === null) return "unreadable";
    const nowMs = Date.now();
    for (const row of file.rows) {
      if (!row.jobKeys.includes(jobKey)) continue;
      if (isSpendRowPending(row, nowMs)) return "pending";
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return false;
    return "unreadable";
  }
  return false;
}

/** Next seller is tried only when nothing was signed and money is still not_paid. */
export function shouldTryNextFindBuyCandidate(
  result: SafePayResult,
  quoteBound: boolean,
  ledgerReservationRemains = false,
  paymentSigningStarted = false,
): boolean {
  if (paymentSigningStarted) return false;
  if (quoteBound) return false;
  if (ledgerReservationRemains) return false;
  if (result.attempts.some((a) => a.signed)) return false;
  if (result.paymentState !== "not_paid") return false;
  if (result.status === "no_payment_required") return false;
  if (result.status === "authorization_pending" || result.status === "already_paid") return false;
  // The wallet cannot cover it. Whether to add money or to buy something cheaper is for the owner to say.
  if (result.balance_shortfall !== undefined) return false;
  if (result.status === "refused") return true;
  if (result.status === "failed") return true;
  return false;
}

export function classifyFindBuyPayException(error: unknown, signingStarted: boolean): string[] {
  if (signingStarted) return ["settle_failed"];
  const kind = findBuyPayErrorKind(error) ?? (isSpendLedgerFailure(error) ? "ledger" : null);
  if (kind === "find") return ["find_unavailable"];
  if (kind === "seller") return ["seller_unreachable"];
  if (kind === "ledger") return ["spend_ledger_unreadable"];
  return ["safe_pay"];
}

export async function quoteFindAndBuy(
  source: FindBuySource,
  options: FindAndBuyQuoteOptions,
): Promise<FindAndBuyQuoteResult> {
  let norm;
  try {
    norm = normalizeFindBuySource(source);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    const code = msg.startsWith("invalid_url") ? "invalid_url" : "invalid_query";
    return {
      quoteId: "",
      jobFingerprint: "",
      selected: null,
      alternatives: [],
      expiresAt: new Date().toISOString(),
      protectRefund: "unknown",
      reasonCodes: [code],
    };
  }
  const payer = String(options.account.address);
  const jobKey = await findBuyJobKeySha256(payer, source);
  const fetchFn = options.fetch ?? globalThis.fetch;
  const apiBase = (options.apiUrl ?? DEFAULT_API_URL).replace(/\/$/, "");
  const quoteApiKey =
    options.apiKey !== undefined && typeof options.apiKey === "string" && options.apiKey.trim() !== ""
      ? options.apiKey.trim()
      : undefined;
  const checkTimeoutMs = options.checkTimeoutMs ?? DEFAULT_SAFE_PAY_CHECK_TIMEOUT_MS;
  const cap = resolveMaxPerTxUsd(options.maxUsd, options.maxPerTxCeilingUsd);
  if (cap.refusedInput) {
    return {
      quoteId: "",
      jobFingerprint: jobFingerprintFromKey(jobKey),
      selected: null,
      alternatives: [],
      expiresAt: new Date().toISOString(),
      protectRefund: "unknown",
      reasonCodes: ["spend_rule_refused"],
    };
  }
  const maxMicros = usdToMicrosFloor(cap.effective);
  if (maxMicros === null) {
    return {
      quoteId: "",
      jobFingerprint: jobFingerprintFromKey(jobKey),
      selected: null,
      alternatives: [],
      expiresAt: new Date().toISOString(),
      protectRefund: "unknown",
      reasonCodes: ["spend_rule_refused"],
    };
  }
  const wanted = options.maxCandidates ?? MAX_CANDIDATES;
  if (!Number.isFinite(wanted) || wanted < 1 || wanted > MAX_CANDIDATES) {
    return {
      quoteId: "",
      jobFingerprint: jobFingerprintFromKey(jobKey),
      selected: null,
      alternatives: [],
      expiresAt: new Date().toISOString(),
      protectRefund: "unknown",
      reasonCodes: ["invalid_max_candidates"],
    };
  }
  const maxCandidates = Math.trunc(wanted);

  const found = await findBuyCandidates(source, maxMicros, {
    apiUrl: options.apiUrl,
    fetch: fetchFn,
    checkTimeoutMs,
    maxCandidates,
  });
  if (found.status === "unavailable") {
    return {
      quoteId: "",
      jobFingerprint: jobFingerprintFromKey(jobKey),
      selected: null,
      alternatives: [],
      expiresAt: new Date().toISOString(),
      protectRefund: "unknown",
      reasonCodes: ["find_unavailable"],
    };
  }
  const protectRefund = found.protectRefund;
  const leftOutField = found.leftOut === undefined ? {} : { leftOut: found.leftOut };
  const urls = found.urls;
  if (urls.length === 0) {
    return {
      quoteId: "",
      jobFingerprint: jobFingerprintFromKey(jobKey),
      selected: null,
      alternatives: [],
      expiresAt: new Date().toISOString(),
      protectRefund,
      reasonCodes: ["find_empty"],
      ...leftOutField,
    };
  }

  const store = createFindBuyQuoteStore(options.spendDir);
  const now = Date.now();
  const quoteId = crypto.randomUUID();
  const selectedUrls = urls.slice(0, maxCandidates);
  const alternatives: FindAndBuyQuoteResult["alternatives"] = [];
  let selected: FindAndBuyQuoteSelected | null = null;

  for (const url of selectedUrls) {
    const probe = await probeSellerQuote402(url, fetchFn, checkTimeoutMs);
    if (probe.ok === false) {
      alternatives.push({ url, host: hostOf(url), quoteStatus: probe.reason });
      continue;
    }
    if (!acceptIsBaseUsdc(probe.accept)) {
      alternatives.push({ url, host: hostOf(url), quoteStatus: "unsupported" });
      continue;
    }
    const micros = BigInt(probe.accept.amount);
    if (micros > maxMicros) {
      alternatives.push({ url, host: hostOf(url), quoteStatus: "skipped_cap" });
      continue;
    }
    const policyCode = await quotePolicyRefusal(
      url,
      fetchFn,
      apiBase,
      quoteApiKey,
      options.allowWarn,
      options.allowUnknown,
    );
    if (policyCode !== null) {
      alternatives.push({ url, host: hostOf(url), quoteStatus: policyCode });
      continue;
    }
    if (selected === null) {
      selected = {
        url,
        host: hostOf(url),
        amountUsd: microsToUsdDisplay(probe.accept.amount),
        amountMicros: probe.accept.amount,
        payTo: probe.accept.payTo,
        network: probe.accept.network,
        asset: probe.accept.asset,
      };
    } else {
      alternatives.push({ url, host: hostOf(url), quoteStatus: "probed" });
    }
  }

  const file: FindBuyQuoteFile = {
    version: 1,
    quoteId,
    jobFingerprint: jobFingerprintFromKey(jobKey),
    jobKey,
    payer,
    source: norm,
    createdAtMs: now,
    expiresAtMs: now + QUOTE_TTL_MS,
    consumed: false,
    selected: selected
      ? {
          url: selected.url,
          host: selected.host,
          amountMicros: selected.amountMicros,
          payTo: selected.payTo,
          network: selected.network,
          asset: selected.asset,
        }
      : null,
  };
  try {
    await store.write(file);
  } catch {
    return {
      quoteId: "",
      jobFingerprint: file.jobFingerprint,
      selected: null,
      alternatives,
      expiresAt: new Date(file.expiresAtMs).toISOString(),
      protectRefund,
      reasonCodes: ["spend_ledger_unreadable"],
      ...leftOutField,
    };
  }

  return {
    quoteId,
    jobFingerprint: file.jobFingerprint,
    selected,
    alternatives,
    expiresAt: new Date(file.expiresAtMs).toISOString(),
    protectRefund,
    reasonCodes: selected ? [] : quoteFailureReasons(alternatives),
    ...leftOutField,
  };
}

export async function buyFindAndBuy(source: FindBuySource, options: FindAndBuyOptions): Promise<FindAndBuyResult> {
  if (!options.spendLedger) {
    return refuseBuy(["spend_ledger_unreadable"]);
  }
  const result = await buyOnce(source, options);
  if (result.paymentState !== "not_paid" || result.reasonCodes.includes("wallet_did_not_sign")) return result;
  // Why this call stopped says nothing about an earlier payment for the job, so the ledger is asked.
  let jobKey: string;
  try {
    jobKey = await findBuyJobKeySha256(String(options.account.address), source);
  } catch {
    // Not a job, so nothing was ever paid for it.
    return result;
  }
  const earlier = await reportLedgerJob({
    ledger: options.spendLedger, jobKeys: [jobKey], rpcUrl: options.rpcUrl, rpcUrls: options.rpcUrls, fetch: options.fetch ?? globalThis.fetch,
  });
  if (earlier.paymentState === "not_paid") return result;
  const reasonCodes = [...new Set([...result.reasonCodes, ...(earlier.reasonCodes ?? [])])];
  if (earlier.unreadable) return { ...result, paymentState: earlier.paymentState, reasonCodes };
  return {
    ...result,
    status: result.status === "refused" ? "paid_outcome_unknown" : result.status,
    paymentState: earlier.paymentState,
    previousPayment: earlier.previousPayment,
    reasonCodes,
  };
}

async function buyOnce(source: FindBuySource, options: FindAndBuyOptions): Promise<FindAndBuyResult> {
  const callStart = options.callStart ?? (await spendLedgerCallStart(options.spendLedger));
  let norm;
  try {
    norm = normalizeFindBuySource(source);
  } catch (err) {
    return sourceRefusal(err);
  }
  const payer = String(options.account.address);
  const jobKey = await findBuyJobKeySha256(payer, source);
  const fetchFn = options.fetch ?? globalThis.fetch;
  const checkTimeoutMs = options.checkTimeoutMs ?? DEFAULT_SAFE_PAY_CHECK_TIMEOUT_MS;
  const cap = resolveMaxPerTxUsd(options.maxUsd, options.maxPerTxCeilingUsd);
  const quoteBound = options.quoteId !== undefined;
  if (cap.refusedInput) return refuseBuy(["spend_rule_refused"], quoteBound);
  const store = createFindBuyQuoteStore(options.spendDir);
  let payUrl: string | null = null;
  const capMicros = usdToMicrosFloor(cap.effective);
  if (capMicros === null) return refuseBuy(["spend_rule_refused"], quoteBound);
  let maxMicros = capMicros;
  let quoteIssuedAt: number | undefined;
  let quoteExpiresAt: number | undefined;
  let quoteIdForPay: string | undefined;
  let pendingQuoteAccept: SafePayOptions["quotedAccept"];
  let findBuy: SafePayOptions["findBuy"] = { jobKey };

  if (options.quoteId !== undefined) {
    if (!validateQuoteId(options.quoteId)) {
      return refuseBuy(["quote_stale"], true);
    }
    const quote = await store.read(options.quoteId);
    if (quote === null) return refuseBuy(["quote_stale"], true);
    if (quote.consumed) return refuseBuy(["quote_stale"], true);
    if (Date.now() > quote.expiresAtMs) return refuseBuy(["quote_expired"], true);
    if (!quoteMatchesJob(quote, payer, source)) return refuseBuy(["quote_job_mismatch"], true);
    if (quote.jobKey !== jobKey) return refuseBuy(["quote_job_mismatch"], true);
    if (quote.selected === null) return refuseBuy(["quote_stale"], true);
    const stop = await quoteLedgerStop(options, fetchFn, { jobKey, createdAtMs: quote.createdAtMs, url: quote.selected.url });
    if (stop !== null) return stop;
    if (!acceptIsBaseUsdc(quote.selected)) return refuseBuy(["safe_pay"], true);
    const quoteCap = BigInt(quote.selected.amountMicros);
    if (quoteCap < maxMicros) maxMicros = quoteCap;
    payUrl = quote.selected.url;
    quoteIssuedAt = quote.createdAtMs;
    quoteExpiresAt = quote.expiresAtMs;
    quoteIdForPay = options.quoteId;
    pendingQuoteAccept = {
      payTo: quote.selected.payTo,
      asset: quote.selected.asset,
      network: quote.selected.network,
      maxAmountMicros: quote.selected.amountMicros,
      expiresAtMs: quote.expiresAtMs,
    };
    findBuy = { jobKey, quoteIssuedAtMs: quoteIssuedAt };
  }

  // Asked, answered with an error, and signed are three things: a wallet that only ever answered with errors made no payment.
  const walletCalls = { asked: 0, failed: 0 };
  const walletSignedNothing = () => walletCalls.asked > 0 && walletCalls.failed === walletCalls.asked;
  let paymentSigningStarted = false;
  let paymentSigningUrl: string | null = null;
  let signingCandidateUrl: string | null = null;
  const payAccount: SafePayOptions["account"] = {
    ...options.account,
    signTypedData: async (typed) => {
      paymentSigningStarted = true;
      if (paymentSigningUrl === null && signingCandidateUrl !== null) {
        paymentSigningUrl = signingCandidateUrl;
      }
      walletCalls.asked += 1;
      try {
        return await options.account.signTypedData(typed);
      } catch (error: unknown) {
        walletCalls.failed += 1;
        throw error;
      }
    },
  };

  const session = options.sessionSpend;
  let sessionHeld = false;
  const releaseSession = (spentMicros = 0n) => {
    if (!session || !sessionHeld) return;
    const spent = spentMicros > 0n ? spentMicros : 0n;
    const unused = maxMicros > spent ? maxMicros - spent : 0n;
    session.release(unused);
    sessionHeld = false;
  };
  if (session) {
    if (!session.tryReserve(maxMicros)) return refuseBuy(["spend_rule_refused"], quoteBound);
    sessionHeld = true;
  }

  const payBase = {
    account: payAccount,
    maxAttempts: 1,
    fallback: "off" as const,
    fetch: fetchFn,
    checkTimeoutMs,
    spendLedger: options.spendLedger,
    callStart,
    ...(options.checkBalance === true ? { checkBalance: true } : {}),
    ...(options.holdUntilAcknowledged === true ? { holdUntilAcknowledged: true } : {}),
    jobKeys: [jobKey],
    network: "base" as const,
    ...(options.apiUrl === undefined ? {} : { apiUrl: options.apiUrl }),
    ...(options.apiKey === undefined ? {} : { apiKey: options.apiKey }),
    ...(options.allowWarn === undefined ? {} : { allowWarn: options.allowWarn }),
    ...(options.rpcUrl === undefined ? {} : { rpcUrl: options.rpcUrl }),
    ...(options.rpcUrls === undefined ? {} : { rpcUrls: options.rpcUrls }),
    findBuy,
  };

  const finishPay = (
    result: Awaited<ReturnType<typeof safePay>>,
    signedAfterPay: boolean,
    releaseSessionBudget = true,
    sellerUrl?: string,
    protectRefund: FindAndBuyQuoteResult["protectRefund"] = findProtectRefund,
  ): FindAndBuyResult => ({
    ...resolveFindBuyPayFinish({
      result,
      signedAfterPay,
      paymentSigningStarted,
      quoteBound,
      releaseSession,
      releaseSessionBudget,
      ...(sellerUrl === undefined ? {} : { sellerUrl }),
    }),
    protectRefund,
  });

  let lastPayResult: Awaited<ReturnType<typeof safePay>> | null = null;
  let findProtectRefund: FindAndBuyQuoteResult["protectRefund"] = "unknown";

  try {
    let candidateUrls: string[] | null = payUrl !== null ? [payUrl] : null;
    let findLeftOut: FindLeftOut | undefined;
    if (candidateUrls === null) {
      const found = await findBuyCandidates(source, maxMicros, {
        apiUrl: options.apiUrl,
        fetch: fetchFn,
        checkTimeoutMs,
        maxCandidates: MAX_CANDIDATES,
      });
      if (found.status === "unavailable") {
        releaseSession(0n);
        return refuseBuy(["find_unavailable"], quoteBound);
      }
      findProtectRefund = found.protectRefund;
      findLeftOut = found.leftOut;
      if (found.urls.length === 0) {
        releaseSession(0n);
        return refuseBuy(["find_empty"], quoteBound, { leftOut: findLeftOut });
      }
      candidateUrls = found.urls;
    }

    let lastRefused: FindAndBuyResult | null = null;
    for (const url of candidateUrls) {
      signingCandidateUrl = url;
      paymentSigningUrl = null;
      let quotedAccept = pendingQuoteAccept;
      let claimedQuoteId: string | undefined;
      if (quoteIdForPay !== undefined) {
        if (Date.now() > (quoteExpiresAt ?? 0)) {
          releaseSession(0n);
          return refuseBuy(["quote_expired"], quoteBound);
        }
        const claimed = await store.claimForBuy(quoteIdForPay);
        if (claimed === null) {
          releaseSession(0n);
          return refuseBuy(["quote_stale"], quoteBound);
        }
        claimedQuoteId = quoteIdForPay;
        quotedAccept = pendingQuoteAccept;
      } else {
        const probe = await probeSellerQuote402(url, fetchFn, checkTimeoutMs);
        if (probe.ok === false) {
          if (probe.reason === "no_payment") {
            quotedAccept = {
              ...baseUsdcQuotedCap(maxMicros),
              sellerAnsweredFreeOnProbe: true,
              ...(probe.probeFreeSnapshot === undefined ? {} : { probeFreeSnapshot: probe.probeFreeSnapshot }),
            };
          } else {
            const codes =
              probe.reason === "unsupported" ? ["safe_pay"] : [`find_probe_${probe.reason}`];
            lastRefused = refuseBuy(codes, quoteBound);
            continue;
          }
        } else {
          if (!acceptIsBaseUsdc(probe.accept)) {
            lastRefused = refuseBuy(["safe_pay"], quoteBound);
            continue;
          }
          const ask = BigInt(probe.accept.amount);
          if (ask > maxMicros) {
            lastRefused = refuseBuy(["skipped_cap"], quoteBound);
            continue;
          }
          quotedAccept = {
            payTo: probe.accept.payTo,
            asset: probe.accept.asset,
            network: probe.accept.network,
            maxAmountMicros: probe.accept.amount,
          };
        }
      }

      const acceptForPay = quotedAccept ?? baseUsdcQuotedCap(maxMicros);
      let result: Awaited<ReturnType<typeof safePay>>;
      try {
        result = await safePay(url, undefined, {
          ...payBase,
          maxUsd: maxUsdForMicrosCap(maxMicros),
          quotedAccept: acceptForPay,
        });
      } catch (error: unknown) {
        if (walletSignedNothing()) {
          // The quote goes back too, so the same quote can be bought once the wallet agrees.
          if (claimedQuoteId !== undefined) await store.abortClaim(claimedQuoteId);
          releaseSession(0n);
          return { ...refuseBuy(["wallet_did_not_sign"], quoteBound), finalUrl: url, protectRefund: findProtectRefund };
        }
        if (claimedQuoteId !== undefined) {
          if (paymentSigningStarted) {
            try {
              await store.commitConsumed(claimedQuoteId);
            } catch (consumeError: unknown) {
              throw findBuyPayError("ledger", consumeError);
            }
          } else {
            try {
              await store.abortClaim(claimedQuoteId);
            } catch (abortError: unknown) {
              throw findBuyPayError("ledger", abortError);
            }
          }
        }
        const kind = safePayExceptionKind(error);
        if (kind !== null) throw findBuyPayError(kind, error);
        throw error;
      }
      lastPayResult = result;
      const signed = result.attempts.some((a) => a.signed);
      if (claimedQuoteId !== undefined) {
        if (signed || paymentSigningStarted) {
          await store.commitConsumed(claimedQuoteId);
        } else {
          await store.abortClaim(claimedQuoteId);
        }
      }

      const settled = finishPay(result, signed, false, url);
      if (signed || signingStartedButPayUnconfirmed(paymentSigningStarted, result, signed)) {
        finishPay(result, signed, true, url);
        return settled;
      }
      if (
        result.status === "no_payment_required"
        || result.status === "authorization_pending"
        || result.status === "already_paid"
      ) {
        finishPay(result, signed, true, url);
        return settled;
      }
      const ledgerCheck = await jobLedgerReservationCheck(options.spendDir, jobKey);
      if (ledgerCheck === "unreadable") {
        if (paymentSigningStarted) {
          const unreadableResult = {
            ...result,
            reasonCodes: result.reasonCodes.includes("spend_ledger_unreadable")
              ? result.reasonCodes
              : [...result.reasonCodes, "spend_ledger_unreadable"],
          };
          return finishPay(unreadableResult, signed, true, url);
        }
        releaseSession(0n);
        return refuseBuy(["spend_ledger_unreadable"], quoteBound);
      }
      const ledgerReserved = ledgerCheck === "pending";
      if (!shouldTryNextFindBuyCandidate(result, quoteBound, ledgerReserved, paymentSigningStarted)) {
        finishPay(result, signed, true, url);
        return settled;
      }
      lastRefused = {
        status: "refused",
        finalUrl: null,
        spentUsd: 0,
        reasonCodes: result.reasonCodes,
        paymentState: result.paymentState,
        quoteBound,
        response: null,
        attempts: result.attempts,
        ...(result.spend_rule !== undefined ? { spend_rule: result.spend_rule } : {}),
        ...(result.spend_rule_cap_usd !== undefined ? { spend_rule_cap_usd: result.spend_rule_cap_usd } : {}),
        ...(result.spend_ledger_busy_files !== undefined ? { spend_ledger_busy_files: result.spend_ledger_busy_files } : {}),
        ...(result.balance_shortfall !== undefined ? { balance_shortfall: result.balance_shortfall } : {}),
        ...(result.x402_accept !== undefined ? { x402_accept: result.x402_accept } : {}),
        ...(result.approval_hold_facts !== undefined ? { approval_hold_facts: result.approval_hold_facts } : {}),
      };
    }

    releaseSession(0n);
    return lastRefused ?? refuseBuy(["find_empty"], quoteBound);
  } catch (error: unknown) {
    const signingPayResult = payResultForSigningUrl(lastPayResult, paymentSigningUrl);
    if (signingPayResult !== null) {
      const signed = signingPayResult.attempts.some((a) => a.signed);
      if (
        signed
        || signingPayResult.paymentState !== "not_paid"
        || signingStartedButPayUnconfirmed(paymentSigningStarted, signingPayResult, signed)
      ) {
        return finishPay(signingPayResult, signed, true, paymentSigningUrl ?? undefined);
      }
    }
    if (paymentSigningStarted) {
      const failUrl = signingPayResult?.finalUrl ?? paymentSigningUrl ?? "";
      const base = {
        status: "paid_outcome_unknown",
        finalUrl: signingPayResult?.finalUrl ?? paymentSigningUrl,
        spentUsd: signingPayResult?.spentUsd ?? 0,
        reasonCodes: classifyFindBuyPayException(error, true),
        paymentState: "may_have_paid" as const,
        quoteBound,
        response: signingPayResult?.response ?? null,
        attempts: signingPayResult?.attempts ?? [],
      };
      if (signingPayResult !== null && failUrl !== "") {
        return { ...base, ...safePayFieldsForFindBuy(failUrl, signingPayResult) };
      }
      return base;
    }
    releaseSession(0n);
    return refuseBuy(classifyFindBuyPayException(error, false), quoteBound);
  }
}

export { createFindBuyQuoteStore, type FindBuyQuoteStore };
export type { FindLeftOut } from "./find-buy-candidates.js";
export { createSessionSpendReserve, type SessionSpendReserve } from "./session-spend-reserve.js";
export { maxUsdForMicrosCap, resolveMaxPerTxUsd } from "./find-buy-ceiling.js";
export type { FindBuySource } from "./find-buy-job.js";
