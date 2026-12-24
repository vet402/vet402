/**
 * quoteFindAndBuy / buyFindAndBuy: vet402 find with a quote step, then at most one signed payment per job.
 * GET, no request body, Base USDC only. Buy requires a working spend ledger.
 */
import { DEFAULT_API_URL } from "./index.js";
import {
  findBuyJobKeySha256,
  jobFingerprintFromKey,
  normalizeFindBuySource,
  type FindBuySource,
} from "./find-buy-job.js";
import { resolveMaxPerTxUsd, usdToMicrosFloor } from "./find-buy-ceiling.js";
import { probeSellerQuote402 } from "./find-buy-quote-probe.js";
import {
  createFindBuyQuoteStore,
  QUOTE_TTL_MS,
  quoteMatchesJob,
  validateQuoteId,
  type FindBuyQuoteFile,
  type FindBuyQuoteStore,
} from "./file-find-buy-quote-store.js";
import type { SpendLedger } from "./spend-ledger.js";
import type { SessionSpendReserve } from "./session-spend-reserve.js";
import { DEFAULT_SAFE_PAY_CHECK_TIMEOUT_MS, safePay, type SafePayOptions } from "./safe-pay.js";
import { clientIdentityHeaders } from "./user-agent.js";
import { CHAIN_PROFILES } from "./chain-profile.js";

const MAX_CANDIDATES = 2;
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
};

export type FindAndBuyOptions = {
  account: SafePayOptions["account"];
  spendDir: string;
  spendLedger: SpendLedger;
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
};

export type FindAndBuyResult = {
  status: string;
  finalUrl: string | null;
  spentUsd: number;
  reasonCodes: string[];
  paymentState: "not_paid" | "may_have_paid" | "paid";
  quoteBound: boolean;
  response: Response | null;
};

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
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

function rowsOf(body: Record<string, unknown>): string[] {
  if (!Array.isArray(body.alternatives)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const row of body.alternatives) {
    if (!isObject(row) || typeof row.url !== "string") continue;
    try {
      const u = new URL(row.url);
      if (u.protocol !== "https:") continue;
      if (u.username || u.password) continue;
      u.hash = "";
      const key = u.toString();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(key);
    } catch {
      /* skip */
    }
  }
  return out;
}

function refuseBuy(codes: string[], quoteBound = false): FindAndBuyResult {
  return {
    status: "refused",
    finalUrl: null,
    spentUsd: 0,
    reasonCodes: codes,
    paymentState: "not_paid",
    quoteBound,
    response: null,
  };
}

function parseProtectRefund(body: Record<string, unknown>): FindAndBuyQuoteResult["protectRefund"] {
  const raw = body.protect_refund ?? body.protectRefund;
  if (raw === "available" || raw === "none") return raw;
  return "unknown";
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

function microsToUsdNumber(micros: bigint): number {
  return Number(micros) / 1_000_000;
}

function sourceRefusal(err: unknown): FindAndBuyResult {
  const msg = err instanceof Error ? err.message : "";
  if (msg.startsWith("invalid_url")) return refuseBuy(["invalid_url"]);
  return refuseBuy(["invalid_query"]);
}

function acceptIsBaseUsdc(accept: { network: string; asset: string }): boolean {
  return accept.network === BASE_PROFILE.network && accept.asset.toLowerCase() === BASE_PROFILE.asset.toLowerCase();
}

export async function quoteFindAndBuy(
  source: FindBuySource,
  options: FindAndBuyQuoteOptions,
): Promise<FindAndBuyQuoteResult> {
  let norm;
  try {
    norm = normalizeFindBuySource(source);
  } catch {
    return {
      quoteId: "",
      jobFingerprint: "",
      selected: null,
      alternatives: [],
      expiresAt: new Date().toISOString(),
      protectRefund: "unknown",
      reasonCodes: ["invalid_query"],
    };
  }
  const payer = String(options.account.address);
  const jobKey = await findBuyJobKeySha256(payer, source);
  const fetchFn = options.fetch ?? globalThis.fetch;
  const apiBase = (options.apiUrl ?? DEFAULT_API_URL).replace(/\/$/, "");
  const checkTimeoutMs = options.checkTimeoutMs ?? DEFAULT_SAFE_PAY_CHECK_TIMEOUT_MS;
  const cap = resolveMaxPerTxUsd(options.maxUsd, options.maxPerTxCeilingUsd);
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
  const maxCandidates = Math.min(Math.max(wanted, 1), MAX_CANDIDATES);

  const params = new URLSearchParams();
  params.set(norm.kind, norm.value);
  let found: Response;
  try {
    found = await fetchFn(`${apiBase}/find?${params.toString()}`, {
      method: "GET",
      headers: clientIdentityHeaders(),
      signal: AbortSignal.timeout(checkTimeoutMs),
    });
  } catch {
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
  if (!found.ok) {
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
  const parsed = (await found.json().catch(() => null)) as unknown;
  if (!isObject(parsed)) {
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
  const protectRefund = parseProtectRefund(parsed);
  const urls = rowsOf(parsed);
  if (urls.length === 0) {
    return {
      quoteId: "",
      jobFingerprint: jobFingerprintFromKey(jobKey),
      selected: null,
      alternatives: [],
      expiresAt: new Date().toISOString(),
      protectRefund,
      reasonCodes: ["find_empty"],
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
    const micros = BigInt(probe.accept.amount);
    if (micros > maxMicros) {
      alternatives.push({ url, host: hostOf(url), quoteStatus: "skipped_cap" });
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
  await store.write(file);

  return {
    quoteId,
    jobFingerprint: file.jobFingerprint,
    selected,
    alternatives,
    expiresAt: new Date(file.expiresAtMs).toISOString(),
    protectRefund,
    reasonCodes: selected ? [] : quoteFailureReasons(alternatives),
  };
}

export async function buyFindAndBuy(source: FindBuySource, options: FindAndBuyOptions): Promise<FindAndBuyResult> {
  if (!options.spendLedger) {
    return refuseBuy(["spend_ledger_unreadable"]);
  }
  let norm;
  try {
    norm = normalizeFindBuySource(source);
  } catch (err) {
    return sourceRefusal(err);
  }
  const payer = String(options.account.address);
  const jobKey = await findBuyJobKeySha256(payer, source);
  const fetchFn = options.fetch ?? globalThis.fetch;
  const apiBase = (options.apiUrl ?? DEFAULT_API_URL).replace(/\/$/, "");
  const checkTimeoutMs = options.checkTimeoutMs ?? DEFAULT_SAFE_PAY_CHECK_TIMEOUT_MS;
  const cap = resolveMaxPerTxUsd(options.maxUsd, options.maxPerTxCeilingUsd);
  const store = createFindBuyQuoteStore(options.spendDir);
  const quoteBound = options.quoteId !== undefined;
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
    if (quote.selected === null) return refuseBuy(["quote_stale"], true);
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

  const session = options.sessionSpend;
  let sessionHeld = false;
  const releaseSession = (spentUsd = 0) => {
    if (!session || !sessionHeld) return;
    const spentMicros = BigInt(Math.max(0, Math.round(spentUsd * 1_000_000)));
    const unused = maxMicros > spentMicros ? maxMicros - spentMicros : 0n;
    session.release(unused);
    sessionHeld = false;
  };
  if (session) {
    if (!session.tryReserve(maxMicros)) return refuseBuy(["spend_rule_refused"], quoteBound);
    sessionHeld = true;
  }

  const payBase = {
    account: options.account,
    maxAttempts: 1,
    fallback: "off" as const,
    fetch: fetchFn,
    checkTimeoutMs,
    spendLedger: options.spendLedger,
    jobKeys: [jobKey],
    network: "base" as const,
    ...(options.apiKey === undefined ? {} : { apiKey: options.apiKey }),
    ...(options.allowWarn === undefined ? {} : { allowWarn: options.allowWarn }),
    ...(options.rpcUrl === undefined ? {} : { rpcUrl: options.rpcUrl }),
    findBuy,
  };

  const finishPay = (
    result: Awaited<ReturnType<typeof safePay>>,
    signedAfterPay: boolean,
  ): FindAndBuyResult => {
    releaseSession(result.spentUsd);
    const signed = signedAfterPay || result.attempts.some((a) => a.signed);
    if (!signed && result.status === "no_payment_required") {
      return {
        status: "no_payment_required",
        finalUrl: result.finalUrl,
        spentUsd: 0,
        reasonCodes: result.reasonCodes,
        paymentState: "not_paid",
        quoteBound,
        response: result.response,
      };
    }
    if (!signed) {
      return {
        status: "refused",
        finalUrl: null,
        spentUsd: 0,
        reasonCodes: result.reasonCodes,
        paymentState: result.paymentState,
        quoteBound,
        response: null,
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
    };
  };

  let lastPayResult: Awaited<ReturnType<typeof safePay>> | null = null;

  try {
    let candidateUrls: string[] | null = payUrl !== null ? [payUrl] : null;
    if (candidateUrls === null) {
      let found: Response;
      try {
        const params = new URLSearchParams();
        params.set(norm.kind, norm.value);
        found = await fetchFn(`${apiBase}/find?${params.toString()}`, {
          method: "GET",
          headers: clientIdentityHeaders(),
          signal: AbortSignal.timeout(checkTimeoutMs),
        });
      } catch {
        releaseSession();
        return refuseBuy(["find_unavailable"], quoteBound);
      }
      if (!found.ok) {
        releaseSession();
        return refuseBuy(["find_unavailable"], quoteBound);
      }
      const body = (await found.json().catch(() => null)) as unknown;
      if (!isObject(body)) {
        releaseSession();
        return refuseBuy(["find_unavailable"], quoteBound);
      }
      const urls = rowsOf(body);
      if (urls.length === 0) {
        releaseSession();
        return refuseBuy(["find_empty"], quoteBound);
      }
      candidateUrls = urls.slice(0, MAX_CANDIDATES);
    }

    let lastRefused: FindAndBuyResult | null = null;
    for (const url of candidateUrls) {
      let quotedAccept = pendingQuoteAccept;
      let claimedQuoteId: string | undefined;
      if (quoteIdForPay !== undefined) {
        if (Date.now() > (quoteExpiresAt ?? 0)) {
          releaseSession();
          return refuseBuy(["quote_expired"], quoteBound);
        }
        const claimed = await store.claimForBuy(quoteIdForPay);
        if (claimed === null) {
          releaseSession();
          return refuseBuy(["quote_stale"], quoteBound);
        }
        claimedQuoteId = quoteIdForPay;
        quotedAccept = pendingQuoteAccept;
      } else {
        const probe = await probeSellerQuote402(url, fetchFn, checkTimeoutMs);
        if (probe.ok === false) {
          if (probe.reason === "no_payment") {
            quotedAccept = undefined;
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

      const maxUsdPay = microsToUsdNumber(maxMicros);
      const result = await safePay(url, undefined, {
        ...payBase,
        maxUsd: maxUsdPay,
        ...(quotedAccept === undefined ? {} : { quotedAccept }),
      });
      lastPayResult = result;
      const signed = result.attempts.some((a) => a.signed);
      if (signed && claimedQuoteId !== undefined) {
        await store.commitConsumed(claimedQuoteId);
      } else if (claimedQuoteId !== undefined) {
        await store.abortClaim(claimedQuoteId);
      }

      if (signed) {
        return finishPay(result, true);
      }
      if (result.status === "no_payment_required") {
        return finishPay(result, false);
      }
      if (result.status === "authorization_pending" || result.status === "already_paid") {
        return finishPay(result, signed);
      }
      lastRefused = {
        status: "refused",
        finalUrl: null,
        spentUsd: 0,
        reasonCodes: result.reasonCodes,
        paymentState: result.paymentState,
        quoteBound,
        response: null,
      };
      if (quoteBound) break;
    }

    releaseSession();
    return lastRefused ?? refuseBuy(["find_empty"], quoteBound);
  } catch {
    if (lastPayResult?.attempts.some((a) => a.signed)) {
      return finishPay(lastPayResult, true);
    }
    releaseSession();
    return refuseBuy(["spend_ledger_unreadable"], quoteBound);
  }
}

export { createFindBuyQuoteStore, type FindBuyQuoteStore };
export { createSessionSpendReserve, type SessionSpendReserve } from "./session-spend-reserve.js";
export { resolveMaxPerTxUsd } from "./find-buy-ceiling.js";
export type { FindBuySource } from "./find-buy-job.js";