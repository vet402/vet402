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

const MAX_CANDIDATES = 2;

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
  protectRefund: "unknown";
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

function refuseBuy(codes: string[]): FindAndBuyResult {
  return {
    status: "refused",
    finalUrl: null,
    spentUsd: 0,
    reasonCodes: codes,
    paymentState: "not_paid",
    quoteBound: false,
  };
}

export async function quoteFindAndBuy(
  source: FindBuySource,
  options: FindAndBuyQuoteOptions,
): Promise<FindAndBuyQuoteResult> {
  const norm = normalizeFindBuySource(source);
  const payer = String(options.account.address);
  const jobKey = await findBuyJobKeySha256(payer, source);
  const fetchFn = options.fetch ?? globalThis.fetch;
  const apiBase = (options.apiUrl ?? DEFAULT_API_URL).replace(/\/$/, "");
  const checkTimeoutMs = options.checkTimeoutMs ?? DEFAULT_SAFE_PAY_CHECK_TIMEOUT_MS;
  const cap = resolveMaxPerTxUsd(options.maxUsd, options.maxPerTxCeilingUsd);
  const maxMicros = usdToMicrosFloor(cap.effective);
  const maxCandidates = Math.min(options.maxCandidates ?? MAX_CANDIDATES, MAX_CANDIDATES);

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
  const urls = rowsOf(parsed);
  if (urls.length === 0) {
    return {
      quoteId: "",
      jobFingerprint: jobFingerprintFromKey(jobKey),
      selected: null,
      alternatives: [],
      expiresAt: new Date().toISOString(),
      protectRefund: "unknown",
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
    const probe = await probeSellerQuote402(url, fetchFn);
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
    protectRefund: "unknown",
    reasonCodes: selected ? [] : ["find_empty"],
  };
}

export async function buyFindAndBuy(source: FindBuySource, options: FindAndBuyOptions): Promise<FindAndBuyResult> {
  if (!options.spendLedger) {
    return refuseBuy(["spend_ledger_unreadable"]);
  }
  const norm = normalizeFindBuySource(source);
  const payer = String(options.account.address);
  const jobKey = await findBuyJobKeySha256(payer, source);
  const fetchFn = options.fetch ?? globalThis.fetch;
  const apiBase = (options.apiUrl ?? DEFAULT_API_URL).replace(/\/$/, "");
  const checkTimeoutMs = options.checkTimeoutMs ?? DEFAULT_SAFE_PAY_CHECK_TIMEOUT_MS;
  const cap = resolveMaxPerTxUsd(options.maxUsd, options.maxPerTxCeilingUsd);
  const store = createFindBuyQuoteStore(options.spendDir);
  const quoteBound = options.quoteId !== undefined;
  let quotedAccept: SafePayOptions["quotedAccept"];
  let payUrl: string | null = null;
  let maxMicros = usdToMicrosFloor(cap.effective);
  let quoteIssuedAt: number | undefined;
  let findBuy: SafePayOptions["findBuy"] = { jobKey };

  if (options.quoteId !== undefined) {
    if (!validateQuoteId(options.quoteId)) {
      return refuseBuy(["quote_stale"]);
    }
    const quote = await store.read(options.quoteId);
    if (quote === null) return refuseBuy(["quote_stale"]);
    if (quote.consumed) return refuseBuy(["quote_stale"]);
    if (Date.now() > quote.expiresAtMs) return refuseBuy(["quote_expired"]);
    if (!quoteMatchesJob(quote, payer, source)) return refuseBuy(["quote_job_mismatch"]);
    if (quote.selected === null) return refuseBuy(["quote_stale"]);
    quotedAccept = {
      payTo: quote.selected.payTo,
      asset: quote.selected.asset,
      network: quote.selected.network,
      maxAmountMicros: quote.selected.amountMicros,
    };
    const quoteCap = BigInt(quote.selected.amountMicros);
    if (quoteCap < maxMicros) maxMicros = quoteCap;
    payUrl = quote.selected.url;
    quoteIssuedAt = quote.createdAtMs;
    findBuy = { jobKey, quoteIssuedAtMs: quoteIssuedAt };
    const marked = await store.markConsumed(options.quoteId);
    if (!marked) return refuseBuy(["quote_stale"]);
  }

  const session = options.sessionSpend;
  const maxUsd = Number(maxMicros) / 1_000_000;
  if (session && !session.tryReserve(maxUsd)) {
    return refuseBuy(["spend_rule_refused"]);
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
    ...(quotedAccept === undefined ? {} : { quotedAccept }),
    ...(findBuy === undefined ? {} : { findBuy }),
  };

  const finish = (
    result: Awaited<ReturnType<typeof safePay>>,
    spentReserveUsd: number,
  ): FindAndBuyResult => {
    const signed = result.attempts.some((a) => a.signed);
    const spent = result.spentUsd;
    if (session) {
      if (signed) session.release(spentReserveUsd - spent);
      else session.release(spentReserveUsd);
    }

    if (!signed && result.status === "no_payment_required") {
      return {
        status: "no_payment_required",
        finalUrl: result.finalUrl,
        spentUsd: 0,
        reasonCodes: result.reasonCodes,
        paymentState: "not_paid",
        quoteBound,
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
      };
    }

    if (result.status === "no_payment_required") {
      return {
        status: "no_payment_required",
        finalUrl: result.finalUrl,
        spentUsd: 0,
        reasonCodes: result.reasonCodes,
        paymentState: "not_paid",
        quoteBound,
      };
    }

    const stop = result.status === "paid" ? "paid" : "paid_outcome_unknown";
    return {
      status: stop,
      finalUrl: result.finalUrl,
      spentUsd: spent,
      reasonCodes: result.reasonCodes,
      paymentState: result.paymentState,
      quoteBound,
    };
  };

  try {
    let candidateUrls: string[] | null = payUrl !== null ? [payUrl] : null;
    if (candidateUrls === null) {
      const params = new URLSearchParams();
      params.set(norm.kind, norm.value);
      const found = await fetchFn(`${apiBase}/find?${params.toString()}`, {
        method: "GET",
        headers: clientIdentityHeaders(),
        signal: AbortSignal.timeout(checkTimeoutMs),
      });
      if (!found.ok) return refuseBuy(["find_unavailable"]);
      const body = (await found.json().catch(() => null)) as unknown;
      if (!isObject(body)) return refuseBuy(["find_unavailable"]);
      const urls = rowsOf(body);
      if (urls.length === 0) return refuseBuy(["find_empty"]);
      candidateUrls = urls.slice(0, MAX_CANDIDATES);
    }

    let lastRefused: FindAndBuyResult | null = null;
    for (const url of candidateUrls) {
      const amountUsd = maxUsd;
      const result = await safePay(url, undefined, {
        ...payBase,
        maxUsd: amountUsd,
      });
      const signed = result.attempts.some((a) => a.signed);
      if (signed) {
        return finish(result, maxUsd);
      }
      if (result.status === "no_payment_required") {
        return finish(result, maxUsd);
      }
      if (result.status === "authorization_pending" || result.status === "already_paid") {
        return finish(result, maxUsd);
      }
      lastRefused = {
        status: "refused",
        finalUrl: null,
        spentUsd: 0,
        reasonCodes: result.reasonCodes,
        paymentState: result.paymentState,
        quoteBound,
      };
      if (quoteBound) break;
    }

    if (session) session.release(maxUsd);
    return lastRefused ?? refuseBuy(["find_empty"]);
  } catch {
    if (session) session.release(maxUsd);
    return refuseBuy(["spend_ledger_unreadable"]);
  }
}

export { createFindBuyQuoteStore, type FindBuyQuoteStore };
export { createSessionSpendReserve, type SessionSpendReserve } from "./session-spend-reserve.js";
export { resolveMaxPerTxUsd } from "./find-buy-ceiling.js";
export type { FindBuySource } from "./find-buy-job.js";