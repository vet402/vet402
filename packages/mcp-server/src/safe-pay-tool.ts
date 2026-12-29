/**
 * `safe_pay` (SAFE_PAY_ROADMAP A4, 2026-12-06). The local stdio server only.
 *
 * Calls `safePay` from `@vet402/sdk` with the wallet the person running this server put in its own env
 * (`VOUCH_PAYER_PRIVATE_KEY`, viem installed). vet402 never sees the key: the SDK signs on this machine,
 * and vet402's API only answers the resolve and decision reads.
 *
 * Rules this file keeps:
 * - The key is never read here. `index.ts` builds the signer and hands only `{ address, signTypedData }`.
 *   Nothing in the result is taken from the key, and errors are reduced to a code before they leave.
 * - The operator's ceiling (`VOUCH_MAX_PER_TX_USD`) and session cap (`VOUCH_SESSION_MAX_USD`) bound
 *   `maxUsd`. Tool input can lower the limit, never raise it.
 * - The SDK is imported only when a signer exists, and a SDK without `safePay` (before 0.10.8) refuses
 *   with `sdk_too_old` instead of paying through another path.
 * - The answer comes back whole when it is text of up to {@link SAFE_PAY_BODY_PREVIEW_CHARS} characters. A longer or
 *   binary one is saved in full to a local file that the result names (`paid-content.ts`).
 * - The summary never says "not paid" when money moved or may have moved. It is built from the SDK's `paymentState`.
 */
import { resolveMcpBearerApiKey } from "./api-client.js";
import { releaseSessionSpend, sessionCapUsd, tryReserveSessionSpend } from "./policy-env.js";
import {
  answerKind,
  answerNotDeliveredSummary,
  DEFAULT_CONTENT_CHARS,
  MAX_CONTENT_BYTES,
  moneySummary, WALLET_ERROR_SUMMARY,
  PAID_CONTENT_DIR_ENV,
  readPaidContent,
  READ_LIMIT_MS,
  type PaidContent,
  type ToolPaymentState,
} from "./paid-content.js";
import { applyEarlierPayment } from "./earlier-payment.js";
import { JOURNAL_UNWRITABLE, paymentJournalNote } from "./payment-journal.js";
import { watchSignatures } from "./signature-watch.js";
import type { BalanceShortfall, SafePayJournal, SpendLedger, SpendLedgerCallStart } from "@vet402/sdk";
import { balanceShortfallSummary, spendSummaryExtras } from "./spend-ledger-notes.js";
import { VIEM_INSTALL_HINT } from "./payer.js";
import { resolveMaxPerTxUsd, ceilingNotes, MAX_PER_TX_USD_ENV } from "./ceiling.js";

export const SAFE_PAY_BODY_PREVIEW_CHARS = DEFAULT_CONTENT_CHARS;

/** JSON-RPC of the payment chain, read when it is unclear whether a payment went through. */
export const PAYMENT_RPC_URL_ENV = "VET402_PAYMENT_RPC_URL";

export type SafePaySigner = {
  address: string;
  signTypedData: (typedData: {
    domain: Record<string, unknown>;
    types: Record<string, { name: string; type: string }[]>;
    primaryType: string;
    message: Record<string, unknown>;
  }) => Promise<string>;
};

export type SafePayToolInput = {
  url: string;
  method?: "GET" | "POST";
  body?: string;
  contentType?: string;
  maxUsd?: number;
  fallback?: "same-use" | "off";
  maxAttempts?: number;
  /** Extra headers for the seller. */
  headers?: Record<string, string>;
  /** Characters of the answer put into the result. Longer answers are saved to a file. */
  maxContentChars?: number;
  /** Buy again although an earlier payment for the same request went through without an answer. */
  allowRepeatPayment?: boolean;
};

/** The part of the SDK result this tool reads. */
type SdkSafePayResult = {
  status: string;
  finalUrl: string | null;
  response: Response | null;
  attempts: unknown[];
  alternatives: unknown[];
  spentUsd: number;
  delivery: unknown;
  receipt: unknown;
  refundRequest: unknown;
  reasonCodes: string[];
  receiptStoreError: string | null;
  paymentState?: ToolPaymentState;
  previousPayment?: unknown;
  spend_rule?: string;
  spend_rule_cap_usd?: number;
  spend_ledger_busy_files?: string[];
  /** Set when the wallet holds less than this payment needs. Nothing was signed. */
  balance_shortfall?: BalanceShortfall;
  x402_accept?: { network: string; amount: string; payTo: string; asset: string };
  approval_hold_facts?: Record<string, unknown>;
};

type SdkSafePay = (url: string, init: RequestInit | undefined, options: Record<string, unknown>) => Promise<SdkSafePayResult>;

export type SafePayToolDeps = {
  env: Record<string, string | undefined>;
  /** Null when no payer is configured (no key, a malformed key, or viem missing). */
  signer: SafePaySigner | null;
  /** Loads `@vet402/sdk`. Tests pass a fake. */
  loadSdk?: () => Promise<Record<string, unknown>>;
  fetch?: typeof fetch;
  /** Where signed payments are remembered across restarts. Undefined keeps them in memory. */
  paymentJournal?: unknown;
  spendLedger?: SpendLedger;
  /** What the spend ledger held when the tool call started. */
  callStart?: SpendLedgerCallStart;
  additionalSpendReasonCodes?: string[];
  /** Set only by MCP stdio handlers in index.ts when the installed SDK supports ack. */
  holdUntilAcknowledged?: boolean;
};

export type SafePayToolOutput = {
  status: string;
  /** What happened to the money: paid, may_have_paid or not_paid. */
  payment_state: ToolPaymentState;
  /** True when the money moved and the answer arrived. */
  paid: boolean;
  final_url: string | null;
  spent_usd: number;
  max_usd: number;
  attempts: unknown[];
  alternatives: unknown[];
  delivery: unknown;
  receipt: unknown;
  refund_request: unknown;
  reason_codes: string[];
  /** The earlier payment that stopped this call, when one did. */
  previous_payment: unknown;
  response: PaidContent | null;
  summary: string;
  spend_rule?: string;
  spend_rule_cap_usd?: number;
  spend_ledger_busy_files?: string[];
  /** Set when the wallet holds less than this payment needs. Nothing was signed. */
  balance_shortfall?: BalanceShortfall;
  x402_accept?: { network: string; amount: string; payTo: string; asset: string };
  approval_hold_facts?: Record<string, unknown>;
};

function refused(code: string, maxUsd: number, summary: string): SafePayToolOutput {
  return {
    status: "refused",
    payment_state: "not_paid",
    paid: false,
    final_url: null,
    spent_usd: 0,
    max_usd: maxUsd,
    attempts: [],
    alternatives: [],
    delivery: null,
    receipt: null,
    refund_request: null,
    reason_codes: [code],
    previous_payment: null,
    response: null,
    summary,
  };
}

function earlierLookup(input: SafePayToolInput, deps: SafePayToolDeps): Parameters<typeof applyEarlierPayment>[1] {
  return {
    url: input.url,
    method: input.method,
    body: input.body ?? null,
    payer: deps.signer?.address ?? null,
    paymentJournal: deps.paymentJournal as SafePayJournal | undefined,
    ...(deps.spendLedger === undefined ? {} : { spendLedger: deps.spendLedger }),
    ...(deps.env[PAYMENT_RPC_URL_ENV] ? { rpcUrl: deps.env[PAYMENT_RPC_URL_ENV] } : {}),
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
  };
}

async function finishSafePayRefusal(output: SafePayToolOutput, lookup: ReturnType<typeof earlierLookup>): Promise<SafePayToolOutput> {
  if (output.paid || output.payment_state !== "not_paid") return output;
  return applyEarlierPayment({ ...output, signed: false }, lookup);
}

export function paymentNonceFromSdkResult(result: {
  attempts: unknown[];
  previousPayment?: unknown;
}): string | null {
  for (let i = result.attempts.length - 1; i >= 0; i -= 1) {
    const nonce = (result.attempts[i] as { nonce?: unknown } | null)?.nonce;
    if (typeof nonce === "string" && nonce.length > 0) return nonce;
  }
  const prev = result.previousPayment as { nonce?: unknown } | null | undefined;
  return typeof prev?.nonce === "string" && prev.nonce.length > 0 ? prev.nonce : null;
}

export async function runSafePayTool(input: SafePayToolInput, deps: SafePayToolDeps): Promise<SafePayToolOutput> {
  const lookup = earlierLookup(input, deps);
  const out = await runSafePayToolCore(input, deps);
  return finishSafePayRefusal(out, lookup);
}

async function runSafePayToolCore(input: SafePayToolInput, deps: SafePayToolDeps): Promise<SafePayToolOutput> {
  const ceiling = resolveMaxPerTxUsd(input.maxUsd, deps.env[MAX_PER_TX_USD_ENV]);
  const maxUsd = ceiling.effective;
  const notes = ceilingNotes(ceiling);

  if (deps.signer === null) {
    return refused(
      "payer_not_configured",
      maxUsd,
      `This server has no payer. Set VOUCH_PAYER_PRIVATE_KEY in its env block to enable safe_pay. ${VIEM_INSTALL_HINT} The key stays on this machine.`,
    );
  }

  const load = deps.loadSdk ?? (async () => (await import("@vet402/sdk")) as unknown as Record<string, unknown>);
  const sdk = await load();
  const safePay = sdk.safePay as SdkSafePay | undefined;
  if (typeof safePay !== "function") {
    return refused(
      "sdk_too_old",
      maxUsd,
      "The installed @vet402/sdk has no safePay. Install @vet402/sdk 0.10.8 or later next to this server.",
    );
  }

  const cap = sessionCapUsd(deps.env.VOUCH_SESSION_MAX_USD);
  if (!tryReserveSessionSpend(maxUsd, cap)) {
    return refused(
      "price_above_ceiling",
      maxUsd,
      `Session cumulative cap exceeded (env ${cap} USD). This call signed nothing. Lower maxUsd or raise VOUCH_SESSION_MAX_USD in the server env.`,
    );
  }

  let spent = 0;
  const wallet = watchSignatures();
  try {
    const method = input.method ?? "GET";
    const sendsBody = input.body !== undefined && method !== "GET";
    const defaultPostBody = method === "POST" && input.body === undefined;
    const headers = new Headers(input.headers);
    if ((sendsBody || defaultPostBody) && (input.contentType !== undefined || !headers.has("content-type"))) {
      headers.set("content-type", input.contentType ?? "application/json");
    }
    const init: RequestInit = {
      method,
      headers,
      ...(sendsBody ? { body: input.body } : defaultPostBody ? { body: "{}" } : {}),
    };
    // D-2: VET402_API_KEY wins. VOUCH_API_KEY stays as the fallback.
    const apiKey = resolveMcpBearerApiKey(deps.env);
    const result = await safePay(input.url, init, {
      account: wallet.evm(deps.signer),
      maxResponseBytes: MAX_CONTENT_BYTES,
      responseBodyTimeoutMs: READ_LIMIT_MS,
      maxUsd,
      fallback: input.fallback ?? "same-use",
      ...(input.maxAttempts !== undefined ? { maxAttempts: input.maxAttempts } : {}),
      ...(deps.env.VOUCH_API_URL ? { apiUrl: deps.env.VOUCH_API_URL } : {}),
      ...(apiKey ? { apiKey } : {}),
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
      ...(deps.env[PAYMENT_RPC_URL_ENV] ? { rpcUrl: deps.env[PAYMENT_RPC_URL_ENV] } : {}),
      ...(deps.paymentJournal ? { paymentJournal: deps.paymentJournal } : {}),
      ...(deps.spendLedger === undefined ? {} : { spendLedger: deps.spendLedger }),
      ...(deps.callStart === undefined ? {} : { callStart: deps.callStart }),
      checkBalance: true,
      ...(input.allowRepeatPayment === true ? { allowRepeatPayment: true } : {}),
      ...(deps.holdUntilAcknowledged === true ? { holdUntilAcknowledged: true as const } : {}),
    });
    spent = Math.min(maxUsd, Math.max(Number.isFinite(result.spentUsd) ? result.spentUsd : maxUsd, wallet.signedUsd() ?? maxUsd));
    const signed = result.attempts.some((a) => (a as { signed?: unknown } | null)?.signed === true);
    // An SDK from before 0.13.0 has no paymentState. A signature without a confirmed answer may have moved money.
    const state: ToolPaymentState = result.paymentState ?? (result.status === "paid" ? "paid" : signed ? "may_have_paid" : "not_paid");
    const delivery = result.delivery as { delivered?: unknown; reason?: unknown } | null;
    const content = await readPaidContent(result.response, {
      ...(input.maxContentChars === undefined ? {} : { maxChars: input.maxContentChars }),
      ...(deps.env[PAID_CONTENT_DIR_ENV] ? { dir: deps.env[PAID_CONTENT_DIR_ENV] } : {}),
      reasonCodes: result.reasonCodes,
    });
    const answer = answerKind({
      status: content?.status ?? null, bytes: content?.total_bytes ?? 0, reasonCodes: result.reasonCodes,
      contentTypeMismatch: delivery?.reason === "content_type_mismatch",
    });
    const paid = state === "paid" && (answer === "arrived" || answer === "other_type");
    const note = signed ? paymentJournalNote() : null;
    const spendRule = typeof result.spend_rule === "string" ? result.spend_rule : undefined;
    const spendRuleCapUsd = typeof result.spend_rule_cap_usd === "number" ? result.spend_rule_cap_usd : undefined;
    const busyFiles = Array.isArray(result.spend_ledger_busy_files)
      ? result.spend_ledger_busy_files.filter((p): p is string => typeof p === "string")
      : undefined;
    const spendExtra = spendSummaryExtras({
      reasonCodes: [...result.reasonCodes, ...(deps.additionalSpendReasonCodes ?? [])],
      spendRule,
      ceiling,
      spendRuleCapUsd,
      busyFiles,
      toolCapFieldName: "maxUsd",
    });
    const urlForSummary = result.finalUrl ?? input.url;
    const prevRecord = result.previousPayment as { answerSavedPath?: string } | null;
    const prevSaved = typeof prevRecord?.answerSavedPath === "string" ? prevRecord.answerSavedPath : null;
    const undelivered = result.reasonCodes.some((c) => String(c).includes("answer_not_delivered"));
    const summaryLead =
      result.status === "no_payment_required"
        ? "The seller answered without asking for a payment."
        : result.balance_shortfall !== undefined
          ? balanceShortfallSummary(result.balance_shortfall)
        : undelivered && result.status === "already_paid"
          ? answerNotDeliveredSummary(urlForSummary, prevSaved ?? content?.saved_to)
          : moneySummary({
              state,
              answer,
              url: urlForSummary,
              earlier: !signed,
              status: result.status,
              reasonCodes: result.reasonCodes,
              previousPayment: result.previousPayment,
            });
    const responseOut =
      prevSaved !== null && content !== null && content.saved_to === null
        ? { ...content, saved_to: prevSaved }
        : content;
    const shapeNote =
      (result.delivery as { shapeMatches?: boolean | null } | null)?.shapeMatches === false
        ? "The answer arrived, but its shape differs from the one the seller declared. Read it before you use it."
        : null;
    const lines = [
      summaryLead,
      ...(shapeNote === null ? [] : [shapeNote]),
      `Signed ${spent} USD of ${maxUsd} USD in ${result.attempts.length} attempt(s).`,
      ...notes,
      ...spendExtra,
      ...(note === null ? [] : [note]),
    ];
    return {
      status: result.status,
      payment_state: state,
      paid,
      final_url: result.finalUrl,
      spent_usd: spent,
      max_usd: maxUsd,
      attempts: result.attempts,
      alternatives: result.alternatives,
      delivery: result.delivery,
      receipt: result.receipt,
      refund_request: result.refundRequest,
      reason_codes: [...result.reasonCodes, ...(deps.additionalSpendReasonCodes ?? [])],
      previous_payment: result.previousPayment ?? null,
      response: responseOut,
      summary: lines.join(" "),
      ...(spendRule !== undefined ? { spend_rule: spendRule } : {}),
      ...(spendRuleCapUsd !== undefined ? { spend_rule_cap_usd: spendRuleCapUsd } : {}),
      ...(busyFiles !== undefined ? { spend_ledger_busy_files: busyFiles } : {}),
      ...(result.balance_shortfall !== undefined ? { balance_shortfall: result.balance_shortfall } : {}),
      ...(result.x402_accept !== undefined ? { x402_accept: result.x402_accept } : {}),
      ...(result.approval_hold_facts !== undefined ? { approval_hold_facts: result.approval_hold_facts } : {}),
    };
  } catch (error) {
    if (wallet.signed()) {
      // The SDK returns a result once something is signed. If it ever throws instead, the money may be gone: say so and count it.
      spent = Math.min(maxUsd, wallet.signedUsd() ?? maxUsd);
      return {
        ...refused("after_payment_error", maxUsd, moneySummary({ state: "may_have_paid", answer: "none", url: input.url, earlier: false, status: "failed" })),
        status: "failed",
        payment_state: "may_have_paid",
        spent_usd: spent,
      };
    }
    if (error instanceof Error && error.message.startsWith("payment_journal_unwritable")) {
      return refused("payment_journal_unwritable", maxUsd, JOURNAL_UNWRITABLE);
    }
    if (wallet.asked()) return refused("wallet_did_not_sign", maxUsd, WALLET_ERROR_SUMMARY);
    // Bad input. Nothing was signed.
    throw error;
  } finally {
    // Give back the part of the reservation that was not signed.
    const unspent = Math.max(0, Math.round((maxUsd - spent) * 1_000_000) / 1_000_000);
    if (unspent > 0) releaseSessionSpend(unspent);
  }
}
