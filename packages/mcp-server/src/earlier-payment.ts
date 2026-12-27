/**
 * Before a tool answer says "not_paid", read what is known about an earlier payment for the same request.
 * Never signs and never throws to callers.
 */
import type { EarlierPaymentReport, SafePayJournal, SpendLedger } from "@vet402/sdk";
import { normalizeResourceUrlForAuth } from "./authorization-resource-key.js";
import { moneySummary, type ToolPaymentState } from "./paid-content.js";

export type EarlierPaymentLookup = {
  /** Undefined for a find-and-pay job named by a search. Its payment is found by `job`. */
  url: string | undefined;
  /** What was asked for, as the summary names it. Default: `url`. */
  label?: string;
  method?: string;
  body?: string | null;
  /** Null looks up by URL only across payers. */
  payer: string | null;
  /** The find-and-pay job. Its payment has a key of its own on the spend ledger. */
  job?: { q: string } | { url: string };
  paymentJournal?: SafePayJournal;
  spendLedger?: SpendLedger;
  /** The call asks for another payment for the same request. */
  allowRepeatPayment?: boolean;
  rpcUrl?: string;
  svmRpcUrl?: string;
  fetch?: typeof fetch;
};

type UnreadRecord = NonNullable<EarlierPaymentReport["unreadableReason"]>;

async function report(lookup: EarlierPaymentLookup): Promise<EarlierPaymentReport> {
  const { url, payer, job, method, body, paymentJournal, spendLedger, rpcUrl, svmRpcUrl, fetch } = lookup;
  try {
    const sdk = (await import("@vet402/sdk")) as typeof import("@vet402/sdk");
    const common = {
      method,
      body: body ?? null,
      payer,
      ...(lookup.allowRepeatPayment === true ? { allowRepeatPayment: true } : {}),
      ...(rpcUrl === undefined ? {} : { rpcUrl }),
      ...(svmRpcUrl === undefined ? {} : { svmRpcUrl }),
      ...(fetch === undefined ? {} : { fetch }),
    };
    // A job that is not valid was never paid for.
    const jobKeys = job === undefined || payer === null ? [] : await sdk.findBuyJobKeySha256(payer, job).then((key) => [key], () => []);
    if (url === undefined) {
      return jobKeys.length === 0
        ? { paymentState: "not_paid", previousPayment: null, unreadable: false }
        : await sdk.findEarlierPayment({ ...common, url: JOB_ONLY_URL, spendLedger, jobKeys });
    }
    if (payer !== null) return await sdk.findEarlierPayment({ ...common, url, paymentJournal, spendLedger, jobKeys });
    const same = (other: string) => normalizeResourceUrlForAuth(other) === normalizeResourceUrlForAuth(url);
    const kept = await sdk.findEarlierPayment({ ...common, url: same, paymentJournal });
    // The spend ledger holds no URL, only a hash of the request, so it is asked with the request itself.
    return kept.paymentState === "not_paid" && spendLedger !== undefined
      ? await sdk.findEarlierPayment({ ...common, url, spendLedger })
      : kept;
  } catch {
    return { paymentState: "may_have_paid", previousPayment: null, unreadable: true, unreadableReason: "journal_unreadable" };
  }
}

/** No request has this URL, so only the job key can match. */
const JOB_ONLY_URL = "https://find-and-pay.invalid/";

function unreadRecordOf(earlier: EarlierPaymentReport): UnreadRecord | null {
  return earlier.unreadableReason ?? (earlier.unreadable ? "journal_unreadable" : null);
}

/** Maps {@link EarlierPaymentReport} to tool fields. Shared by cap exits and refusal upgrades. */
export function paymentStateFromEarlierReport(
  earlier: EarlierPaymentReport,
  url: string,
): { payment_state: ToolPaymentState; summary: string } {
  const unread = unreadRecordOf(earlier);
  const state = unread !== null && earlier.paymentState === "not_paid" ? "may_have_paid" : earlier.paymentState;
  if (state === "not_paid") return { payment_state: paymentStateWhenNoEarlierLookup(), summary: "" };
  return {
    payment_state: state,
    summary: moneySummary({
      state, answer: "none", url, earlier: true, status: "refused",
      reasonCodes: unread === null ? [] : [unread], previousPayment: earlier.previousPayment,
    }),
  };
}

/** Use when no earlier-payment lookup ran (for example session cap with no resource URL). */
export function paymentStateWhenNoEarlierLookup(): ToolPaymentState {
  return "not_paid";
}

type RefusalWithState = {
  payment_state: ToolPaymentState;
  signed?: boolean;
  summary: string;
  reason_codes?: string[];
  refuse_reasons?: string[];
  previous_payment?: unknown;
};

const withCode = (codes: string[], code: string): string[] => (codes.includes(code) ? codes : [...codes, code]);

/** The only exit that turns a fresh "not_paid" refusal into paid / may_have_paid when records say so. */
export async function applyEarlierPayment<T extends RefusalWithState>(
  result: T,
  lookup: EarlierPaymentLookup | null,
): Promise<T> {
  if (result.signed || result.payment_state !== "not_paid" || lookup === null) return result;
  const reasons = [...(result.refuse_reasons ?? []), ...(result.reason_codes ?? [])];
  if (reasons.some((r) => r === "wallet_did_not_sign" || r === "payment_journal_unwritable")) return result;
  const earlier = await report(lookup);
  const mapped = paymentStateFromEarlierReport(earlier, lookup.label ?? lookup.url ?? "");
  if (mapped.payment_state === "not_paid") return result;
  const unread = unreadRecordOf(earlier);
  return {
    ...result,
    ...(unread !== null && Array.isArray(result.reason_codes) ? { reason_codes: withCode(result.reason_codes, unread) } : {}),
    ...(unread !== null && Array.isArray(result.refuse_reasons) ? { refuse_reasons: withCode(result.refuse_reasons, unread) } : {}),
    payment_state: mapped.payment_state,
    previous_payment: earlier.previousPayment ?? result.previous_payment ?? null,
    summary: [result.summary, mapped.summary].filter(Boolean).join(" "),
  };
}

export async function earlierPaymentState(lookup: EarlierPaymentLookup): Promise<{
  payment_state: ToolPaymentState;
  summary: string;
}> {
  return paymentStateFromEarlierReport(await report(lookup), lookup.label ?? lookup.url ?? "");
}
