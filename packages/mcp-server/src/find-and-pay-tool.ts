/**
 * `find_and_pay` — quote or buy through vet402 find, via SDK quoteFindAndBuy / buyFindAndBuy.
 */
import { resolveMcpBearerApiKey } from "./api-client.js";
import { resolveMaxPerTxUsd, ceilingNotes, MAX_PER_TX_USD_ENV } from "./ceiling.js";
import {
  DEFAULT_CONTENT_CHARS,
  moneySummary, WALLET_ERROR_SUMMARY,
  PAID_CONTENT_DIR_ENV,
  readPaidContent,
  READ_LIMIT_MS,
  type PaidContent,
  type ToolPaymentState,
} from "./paid-content.js";
import { PAYMENT_RPC_URL_ENV, type SafePaySigner } from "./safe-pay-tool.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveSpendDirectory, type SpendLedgerSetup } from "./spend-ledger-env.js";
import { balanceShortfallSummary, spendSummaryExtras } from "./spend-ledger-notes.js";
import { mcpSessionSpendBridge } from "./session-spend-bridge.js";
import { VIEM_INSTALL_HINT } from "./payer.js";
import { applyEarlierPayment } from "./earlier-payment.js";
import { watchSignatures } from "./signature-watch.js";
import type { BalanceShortfall, SpendLedger, SpendLedgerCallStart } from "@vet402/sdk";
import { KEYLESS_DAILY_LIMIT_HINT } from "./pro-keyless-hint.js";

export type FindAndPayMode = "quote" | "buy";

/** Used by the tool and by the server handler. A call without `mode` never signs. */
export const DEFAULT_FIND_AND_PAY_MODE: FindAndPayMode = "quote";

export type FindAndPayToolInput = {
  q?: string;
  url?: string;
  mode?: FindAndPayMode;
  quoteId?: string;
  maxUsd?: number;
  maxContentChars?: number;
};

export type FindAndPayToolDeps = {
  env: Record<string, string | undefined>;
  signer: SafePaySigner | null;
  spendSetup: SpendLedgerSetup;
  /** What the spend ledger held when the tool call started. */
  callStart?: SpendLedgerCallStart;
  loadSdk?: () => Promise<Record<string, unknown>>;
  fetch?: typeof fetch;
  additionalSpendReasonCodes?: string[];
  /** Set only by MCP stdio handlers in index.ts when the installed SDK supports ack. */
  holdUntilAcknowledged?: boolean;
};

export type FindAndPayNextAction =
  | "use_response"
  | "call_find_and_pay_buy_with_quote_id"
  | "rephrase_job_or_paste_url"
  | "get_a_new_quote"
  | "use_safe_pay"
  | "stop_or_ask_human";

export type FindAndPayToolOutput = {
  mode_effective: FindAndPayMode;
  summary: string;
  payment_state: ToolPaymentState;
  reason_codes: string[];
  next_action: FindAndPayNextAction;
  max_usd: number;
  quote_id?: string;
  quote_bound?: boolean;
  job_fingerprint?: string;
  selected?: Record<string, unknown> | null;
  alternatives?: Record<string, unknown>[];
  expires_at?: string;
  protect_refund?: string;
  status?: string;
  final_url?: string | null;
  spent_usd?: number;
  response?: PaidContent | null;
  attempts?: unknown[];
  evidence?: unknown;
  undelivered?: unknown[];
  /** The earlier payment that stopped this buy, when one did. */
  previous_payment?: unknown;
  spend_rule?: string;
  spend_rule_cap_usd?: number;
  spend_ledger_busy_files?: string[];
  /** Set when the wallet holds less than this payment needs. Nothing was signed. */
  balance_shortfall?: BalanceShortfall;
  x402_accept?: Record<string, unknown>;
  approval_hold_facts?: Record<string, unknown>;
  left_out?: Record<string, number>;
};

type SdkQuoteResult = {
  quoteId: string;
  jobFingerprint: string;
  selected: {
    url: string;
    host: string;
    amountUsd: number;
    amountMicros: string;
    payTo: string;
    network: string;
    asset: string;
  } | null;
  alternatives: { url: string; host: string; quoteStatus: string }[];
  expiresAt: string;
  protectRefund: string;
  reasonCodes: string[];
  leftOut?: {
    not_get: number;
    input_required: number;
    unknown: number;
    bad_amount: number;
    over_max: number;
  };
};

type SdkProtectRefund = "unknown" | "available" | "none";

type SdkBuyResult = {
  status: string;
  finalUrl: string | null;
  spentUsd: number;
  reasonCodes: string[];
  paymentState: ToolPaymentState;
  quoteBound: boolean;
  response: Response | null;
  attempts?: unknown[];
  evidence?: unknown;
  undelivered?: unknown[];
  spend_rule?: string;
  spend_rule_cap_usd?: number;
  spend_ledger_busy_files?: string[];
  /** Set when the wallet holds less than this payment needs. Nothing was signed. */
  balance_shortfall?: BalanceShortfall;
  x402_accept?: Record<string, unknown>;
  approval_hold_facts?: Record<string, unknown>;
  protectRefund?: SdkProtectRefund;
  /** The record of an earlier payment for this job. Set when it stopped the buy. */
  previousPayment?: { resource?: unknown } | null;
  leftOut?: SdkQuoteResult["leftOut"];
};

function signedUsdFromWallet(
  walletSignedUsd: number | null,
  resultSpentUsd: number,
  maxUsd: number,
): number {
  if (walletSignedUsd !== null && Number.isFinite(walletSignedUsd)) {
    return Math.min(maxUsd, walletSignedUsd);
  }
  if (Number.isFinite(resultSpentUsd)) return Math.min(maxUsd, resultSpentUsd);
  return 0;
}

function hasQAndUrl(input: FindAndPayToolInput): { ok: false; code: string; summary: string } | { ok: true } {
  const hasQ = input.q !== undefined;
  const hasUrl = input.url !== undefined;
  if (!hasQ && !hasUrl) {
    return { ok: false, code: "invalid_query", summary: "Pass exactly one of q or url." };
  }
  if (hasQ && hasUrl) {
    return { ok: false, code: "invalid_query", summary: "Pass exactly one of q or url, not both." };
  }
  return { ok: true };
}

function sourceFromInput(input: FindAndPayToolInput): { q: string } | { url: string } {
  if (input.q !== undefined) return { q: input.q };
  return { url: input.url! };
}

function refused(
  mode: FindAndPayMode,
  maxUsd: number,
  reasonCodes: string[],
  summary: string,
  next: FindAndPayNextAction,
  paymentState: ToolPaymentState = "not_paid",
): FindAndPayToolOutput {
  return {
    mode_effective: mode,
    summary,
    payment_state: paymentState,
    reason_codes: reasonCodes,
    next_action: next,
    max_usd: maxUsd,
  };
}

function pickNextAction(mode: FindAndPayMode, result: {
  status?: string;
  paymentState: ToolPaymentState;
  reasonCodes: string[];
  selected?: SdkQuoteResult["selected"];
  quoteId?: string;
}): FindAndPayNextAction {
  const codes = result.reasonCodes;
  if (mode === "quote") {
    if (result.selected && codes.length === 0 && result.quoteId !== undefined && result.quoteId !== "") {
      return "call_find_and_pay_buy_with_quote_id";
    }
    if (codes.includes("find_empty")) return "rephrase_job_or_paste_url";
    return "stop_or_ask_human";
  }
  if (result.paymentState === "paid" && (result.status === "paid" || result.status === "no_payment_required")) {
    return "use_response";
  }
  // An earlier payment, or one that may exist, comes before any new quote.
  if (result.paymentState !== "not_paid") return "stop_or_ask_human";
  if (
    codes.some(
      (c) =>
        c === "quote_stale" ||
        c === "quote_expired" ||
        c === "quote_job_mismatch" ||
        c === "quote_exceeded",
    )
  ) {
    return "get_a_new_quote";
  }
  if (codes.includes("find_empty")) return "rephrase_job_or_paste_url";
  if (codes.some((c) => c === "safe_pay" || c === "find_probe_unsupported")) return "use_safe_pay";
  return "stop_or_ask_human";
}

function mapSelected(selected: SdkQuoteResult["selected"]) {
  if (selected === null) return null;
  return {
    url: selected.url,
    host: selected.host,
    amount_usd: selected.amountUsd,
    amount_micros: selected.amountMicros,
    pay_to: selected.payTo,
    network: selected.network,
    asset: selected.asset,
  };
}

function mapAlternatives(alts: SdkQuoteResult["alternatives"]) {
  return alts.map((a) => ({
    url: a.url,
    host: a.host,
    quote_status: a.quoteStatus,
  }));
}

function mapLeftOut(left: SdkQuoteResult["leftOut"]) {
  if (left === undefined) return undefined;
  return {
    not_get: left.not_get,
    input_required: left.input_required,
    unknown: left.unknown,
    bad_amount: left.bad_amount,
    over_max: left.over_max,
  };
}

function findEmptyDetail(left: SdkQuoteResult["leftOut"]): string | undefined {
  if (left === undefined) return undefined;
  const blocked = left.input_required + left.unknown + left.not_get;
  if (blocked > 0) {
    return `${blocked} sellers for this job need input, are not GET, or have unclear input requirements. List them with find, then buy with safe_pay using the URL and input.`;
  }
  const parts = [
    ...(left.over_max > 0 ? [`${left.over_max} sellers for this job ask above your cap.`] : []),
    ...(left.bad_amount > 0 ? [`${left.bad_amount} sellers for this job list an amount that cannot be read.`] : []),
  ];
  return parts.length > 0 ? parts.join(" ") : undefined;
}

function quoteHasKeylessDailyLimit(result: SdkQuoteResult): boolean {
  if (result.alternatives.some((a) => a.quoteStatus === "keyless_daily_limit")) return true;
  return result.reasonCodes.includes("keyless_daily_limit");
}

function quoteSummary(result: SdkQuoteResult, maxUsd: number, notes: string[]): string {
  if (result.selected) {
    return [
      `Quote ready for ${result.selected.host} at ${result.selected.amountUsd} USD (cap ${maxUsd} USD).`,
      ...notes,
    ].join(" ");
  }
  const emptyHint = result.reasonCodes.includes("find_empty") ? findEmptyDetail(result.leftOut) : undefined;
  const lead =
    emptyHint ??
    `No payable seller in this find list (${result.reasonCodes.join(", ") || "no match"}).`;
  const limitHint = quoteHasKeylessDailyLimit(result) ? KEYLESS_DAILY_LIMIT_HINT : undefined;
  return [lead, limitHint, ...notes].filter(Boolean).join(" ");
}

function buySummary(
  result: SdkBuyResult,
  maxUsd: number,
  signedUsd: number,
  notes: string[],
  spendExtra: string[],
): string {
  // This call signed nothing and the money state is still not "not_paid": it describes the earlier payment.
  const earlier =
    signedUsd === 0 && result.paymentState !== "not_paid" &&
    (result.previousPayment != null || result.reasonCodes.includes("spend_ledger_unreadable"));
  const paidUrl = result.previousPayment?.resource;
  const answer =
    result.status === "no_payment_required"
      ? "The seller answered without asking for a payment."
      : result.reasonCodes.includes("wallet_did_not_sign") && result.paymentState === "not_paid"
        ? WALLET_ERROR_SUMMARY
      : result.balance_shortfall !== undefined
        ? balanceShortfallSummary(result.balance_shortfall)
      : moneySummary({
          state: result.paymentState,
          answer: result.response ? "arrived" : "none",
          url: result.finalUrl ?? (earlier && typeof paidUrl === "string" && paidUrl !== "" ? paidUrl : "this job"),
          earlier,
          status: result.status,
          reasonCodes: result.reasonCodes,
          previousPayment: result.previousPayment,
        });
  return [answer, `Signed ${signedUsd} USD of ${maxUsd} USD.`, ...notes, ...spendExtra].filter(Boolean).join(" ");
}

export async function runFindAndPayTool(input: FindAndPayToolInput, deps: FindAndPayToolDeps): Promise<FindAndPayToolOutput> {
  const out = await runFindAndPayToolCore(input, deps);
  if (out.mode_effective !== "buy" || out.payment_state !== "not_paid" || !hasQAndUrl(input).ok) return out;
  // The buy itself was not reached or found nothing on its ledger. The URL can still have a payment of its own.
  const told = await applyEarlierPayment(out, {
    url: input.url,
    label: input.url ?? "this job",
    method: "GET",
    payer: deps.signer?.address ?? null,
    job: sourceFromInput(input),
    ...(deps.spendSetup.ledger === undefined ? {} : { spendLedger: deps.spendSetup.ledger }),
    ...(deps.env[PAYMENT_RPC_URL_ENV] ? { rpcUrl: deps.env[PAYMENT_RPC_URL_ENV] } : {}),
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
  });
  return told.payment_state === "not_paid" ? out : { ...told, next_action: "stop_or_ask_human" };
}

async function runFindAndPayToolCore(input: FindAndPayToolInput, deps: FindAndPayToolDeps): Promise<FindAndPayToolOutput> {
  const mode: FindAndPayMode = input.mode ?? DEFAULT_FIND_AND_PAY_MODE;
  const ceiling = resolveMaxPerTxUsd(input.maxUsd, deps.env[MAX_PER_TX_USD_ENV]);
  const maxUsd = ceiling.effective;
  const notes = ceilingNotes(ceiling);
  const one = hasQAndUrl(input);
  if (!one.ok) {
    return refused(mode, maxUsd, [one.code], one.summary, "stop_or_ask_human");
  }

  const spendDirResolved = resolveSpendDirectory(deps.env);
  const quoteSpendPersisted = spendDirResolved !== null;
  if (mode === "buy" && spendDirResolved === null) {
    return refused(
      mode,
      maxUsd,
      ["spend_ledger_unreadable"],
      "Not paid. This tool does not sign a buy when the spend ledger directory is not available on this server.",
      "stop_or_ask_human",
    );
  }
  if (deps.signer === null) {
    const payerSummary =
      mode === "quote"
        ? `Quotes need a payer too (the job key includes the wallet). Set VOUCH_PAYER_PRIVATE_KEY in this server's env block to run find_and_pay. ${VIEM_INSTALL_HINT} The key stays on this machine.`
        : `This server has no payer. Set VOUCH_PAYER_PRIVATE_KEY in its env block to enable find_and_pay. ${VIEM_INSTALL_HINT} The key stays on this machine.`;
    return refused(mode, maxUsd, ["payer_not_configured"], payerSummary, "stop_or_ask_human");
  }

  const load = deps.loadSdk ?? (async () => (await import("@vet402/sdk")) as unknown as Record<string, unknown>);
  const sdk = await load();
  const quoteFindAndBuy = sdk.quoteFindAndBuy as
    | ((source: { q?: string; url?: string }, options: Record<string, unknown>) => Promise<SdkQuoteResult>)
    | undefined;
  const buyFindAndBuy = sdk.buyFindAndBuy as
    | ((source: { q?: string; url?: string }, options: Record<string, unknown>) => Promise<SdkBuyResult>)
    | undefined;
  if (typeof quoteFindAndBuy !== "function" || typeof buyFindAndBuy !== "function") {
    return refused(
      mode,
      maxUsd,
      ["sdk_too_old"],
      "The installed @vet402/sdk has no quoteFindAndBuy or buyFindAndBuy. Install @vet402/sdk 0.14.0 or later next to this server.",
      "stop_or_ask_human",
    );
  }
  // Without a spend directory a quote still needs somewhere to work. It is removed right after the quote.
  const spendDir = spendDirResolved ?? mkdtempSync(join(tmpdir(), "find-pay-quote-"));

  const source = sourceFromInput(input);
  const apiKey = resolveMcpBearerApiKey(deps.env);
  const wallet = watchSignatures();
  const account = wallet.evm(deps.signer);
  const baseOpts = {
    account,
    spendDir,
    maxUsd,
    maxPerTxCeilingUsd: ceiling.ceiling,
    fetch: deps.fetch,
    ...(deps.env.VOUCH_API_URL ? { apiUrl: deps.env.VOUCH_API_URL } : {}),
    ...(apiKey ? { apiKey } : {}),
    ...(deps.env[PAYMENT_RPC_URL_ENV] ? { rpcUrl: deps.env[PAYMENT_RPC_URL_ENV] } : {}),
    checkTimeoutMs: READ_LIMIT_MS,
  };

  if (mode === "quote") {
    const result = await quoteFindAndBuy(source, baseOpts).finally(() => {
      if (!quoteSpendPersisted) rmSync(spendDir, { recursive: true, force: true });
    });
    const sdkReasonCodes = result.reasonCodes;
    const unsavedNotice = !quoteSpendPersisted && result.selected !== null;
    const unsavedSummary = "This quote is not saved, so it cannot bind a buy on this server.";
    const persistNoticeCodes = unsavedNotice ? ["quote_not_saved"] : [];
    const reason_codes = [...sdkReasonCodes, ...persistNoticeCodes, ...(deps.additionalSpendReasonCodes ?? [])];
    const savedQuoteId = quoteSpendPersisted && result.quoteId !== "" ? result.quoteId : undefined;
    const payment_state: ToolPaymentState = "not_paid";
    const next_action = pickNextAction("quote", {
      paymentState: payment_state,
      reasonCodes: sdkReasonCodes,
      selected: result.selected,
      quoteId: savedQuoteId,
    });
    const summaryParts = [
      quoteSummary(result, maxUsd, notes),
      ...(unsavedNotice ? [unsavedSummary] : []),
    ];
    return {
      mode_effective: "quote",
      summary: summaryParts.join(" "),
      payment_state,
      reason_codes,
      next_action,
      max_usd: maxUsd,
      ...(savedQuoteId !== undefined ? { quote_id: savedQuoteId } : {}),
      job_fingerprint: result.jobFingerprint,
      selected: mapSelected(result.selected),
      alternatives: mapAlternatives(result.alternatives),
      expires_at: result.expiresAt,
      protect_refund: result.protectRefund,
      ...(result.leftOut === undefined ? {} : { left_out: mapLeftOut(result.leftOut) }),
    };
  }

  const ledger = deps.spendSetup.ledger as SpendLedger | undefined;
  if (ledger === undefined) {
    return refused(
      mode,
      maxUsd,
      ["spend_ledger_unreadable"],
      "Not paid. This tool does not sign a buy when the spend ledger is not available on this server.",
      "stop_or_ask_human",
    );
  }

  const sessionSpend = mcpSessionSpendBridge(deps.env.VOUCH_SESSION_MAX_USD);
  let payResult: SdkBuyResult | null = null;
  let signedUsdForReturn = 0;
  let contentForReturn: PaidContent | null = null;
  try {
    payResult = await buyFindAndBuy(source, {
      ...baseOpts,
      spendLedger: ledger,
      ...(deps.callStart === undefined ? {} : { callStart: deps.callStart }),
      checkBalance: true,
      sessionSpend,
      ...(input.quoteId !== undefined ? { quoteId: input.quoteId } : {}),
      ...(deps.holdUntilAcknowledged === true ? { holdUntilAcknowledged: true as const } : {}),
    });
    const walletSigned = wallet.signedUsd();
    signedUsdForReturn =
      walletSigned !== null || payResult.paymentState !== "not_paid"
        ? signedUsdFromWallet(walletSigned, payResult.spentUsd, maxUsd)
        : 0;
    const sdkReasonCodes = payResult.reasonCodes;
    const reason_codes = [...sdkReasonCodes, ...(deps.additionalSpendReasonCodes ?? [])];
    const spendRule = typeof payResult.spend_rule === "string" ? payResult.spend_rule : undefined;
    const spendRuleCapUsd = typeof payResult.spend_rule_cap_usd === "number" ? payResult.spend_rule_cap_usd : undefined;
    const busyFiles = Array.isArray(payResult.spend_ledger_busy_files)
      ? payResult.spend_ledger_busy_files.filter((p): p is string => typeof p === "string")
      : undefined;
    const spendExtra = spendSummaryExtras({
      reasonCodes: reason_codes,
      spendRule,
      ceiling,
      spendRuleCapUsd,
      busyFiles,
      toolCapFieldName: "max_usd",
    });
    const findEmptyLead = reason_codes.includes("find_empty")
      ? findEmptyDetail(payResult.leftOut)
      : undefined;
    const next_action = pickNextAction("buy", {
      status: payResult.status,
      paymentState: payResult.paymentState,
      reasonCodes: sdkReasonCodes,
    });
    const protect_refund =
      payResult.protectRefund === "available" || payResult.protectRefund === "none"
        ? payResult.protectRefund
        : "unknown";
    const buySummaryText =
      findEmptyLead !== undefined && payResult.paymentState === "not_paid"
        ? [findEmptyLead, ...notes, ...spendExtra].filter(Boolean).join(" ")
        : buySummary(payResult!, maxUsd, signedUsdForReturn, notes, spendExtra);
    const leftOutField =
      payResult.leftOut === undefined ? {} : { left_out: mapLeftOut(payResult.leftOut) };
    const baseReturn = (): FindAndPayToolOutput => ({
      mode_effective: "buy",
      summary: buySummaryText,
      payment_state: payResult!.paymentState,
      reason_codes,
      next_action,
      max_usd: maxUsd,
      quote_bound: payResult!.quoteBound,
      status: payResult!.status,
      final_url: payResult!.finalUrl,
      spent_usd: signedUsdForReturn,
      protect_refund,
      response: contentForReturn,
      ...(Array.isArray(payResult!.attempts) ? { attempts: payResult!.attempts } : {}),
      ...(payResult!.evidence !== undefined ? { evidence: payResult!.evidence } : {}),
      ...(Array.isArray(payResult!.undelivered) ? { undelivered: payResult!.undelivered } : {}),
      ...(payResult!.previousPayment != null ? { previous_payment: payResult!.previousPayment } : {}),
      ...(spendRule !== undefined ? { spend_rule: spendRule } : {}),
      ...(spendRuleCapUsd !== undefined ? { spend_rule_cap_usd: spendRuleCapUsd } : {}),
      ...(busyFiles !== undefined ? { spend_ledger_busy_files: busyFiles } : {}),
      ...(payResult!.balance_shortfall !== undefined ? { balance_shortfall: payResult!.balance_shortfall } : {}),
      ...(payResult!.x402_accept !== undefined ? { x402_accept: payResult!.x402_accept } : {}),
      ...(payResult!.approval_hold_facts !== undefined ? { approval_hold_facts: payResult!.approval_hold_facts } : {}),
      ...leftOutField,
    });
    // Never throws: an answer that cannot be written to disk still comes back from memory.
    contentForReturn = await readPaidContent(payResult.response, {
      ...(input.maxContentChars === undefined ? {} : { maxChars: input.maxContentChars }),
      ...(deps.env[PAID_CONTENT_DIR_ENV] ? { dir: deps.env[PAID_CONTENT_DIR_ENV] } : {}),
      reasonCodes: reason_codes,
    });
    return baseReturn();
  } catch (error) {
    if (payResult !== null && (payResult.paymentState === "paid" || payResult.paymentState === "may_have_paid")) {
      const sdkReasonCodes = payResult.reasonCodes;
      const reason_codes = [...sdkReasonCodes, ...(deps.additionalSpendReasonCodes ?? [])];
      const signedUsd = signedUsdFromWallet(wallet.signedUsd(), payResult.spentUsd, maxUsd);
      const finalUrl = payResult.finalUrl;
      return {
        mode_effective: "buy",
        summary: buySummary(payResult, maxUsd, signedUsd, notes, []),
        payment_state: payResult.paymentState,
        reason_codes,
        next_action: pickNextAction("buy", {
          status: payResult.status,
          paymentState: payResult.paymentState,
          reasonCodes: sdkReasonCodes,
        }),
        max_usd: maxUsd,
        quote_bound: payResult.quoteBound,
        status: payResult.status,
        final_url: finalUrl,
        spent_usd: signedUsd,
        protect_refund:
          payResult.protectRefund === "available" || payResult.protectRefund === "none"
            ? payResult.protectRefund
            : "unknown",
        response: contentForReturn,
        ...(Array.isArray(payResult.attempts) ? { attempts: payResult.attempts } : {}),
        ...(payResult.evidence !== undefined ? { evidence: payResult.evidence } : {}),
      };
    }
    if (wallet.signed()) {
      const signedUsd = signedUsdFromWallet(wallet.signedUsd(), Number.NaN, maxUsd);
      const payUrl =
        typeof payResult?.finalUrl === "string"
          ? payResult.finalUrl
          : input.url ?? input.q ?? "";
      return {
        mode_effective: "buy",
        summary: moneySummary({
          state: "may_have_paid",
          answer: "none",
          url: payUrl,
          earlier: false,
          status: "failed",
        }),
        payment_state: "may_have_paid",
        reason_codes: ["after_payment_error"],
        next_action: "stop_or_ask_human",
        max_usd: maxUsd,
        status: "failed",
        final_url: payUrl !== "" ? payUrl : null,
        spent_usd: signedUsd,
        protect_refund: "unknown",
        ...(Array.isArray(payResult?.attempts) ? { attempts: payResult!.attempts } : { attempts: [] }),
        ...(payResult?.evidence !== undefined ? { evidence: payResult.evidence } : {}),
      };
    }
    throw error;
  }
}

export const FIND_AND_PAY_BODY_PREVIEW_CHARS = DEFAULT_CONTENT_CHARS;