// ============================================================
// MPP の先払いで判定を返せなかった時の共通処理（paid/check push と鍵なし超過の両方）。
// 入口: keepMppUnusedPrepaidForPayment・unusedPrepaidAnswer・landedLatePrepaidAnswer・isMppLandedUnanswered・refuseLandedUnanswered・MPP_UNUSED_PREPAID_DETAIL。
// ============================================================
import { NextResponse } from "next/server";
import { errorBody } from "@/lib/api/error-body";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { isMppSignatureUsed, keepMppUnusedPrepaid } from "./ledger";
import type { MppVerifyDeps, MppVerifyOk } from "./mpp-verify";

const SUPPORT = "send the transaction signature to support@vet402.com";

export const REFUND_CONTACT_URL = "https://vet402.com/legal/notice#contact";

/** 返金の案内を付ける先払いの答えに足す。charged は変えない。 */
export const MPP_UNUSED_PREPAID_DETAIL =
  "Do not pay again. With the same Authorization header you can ask about a different URL for 24 hours after this challenge expires.";

export type KeptPrepaid = "recorded" | "already_used" | "not_recorded" | "unknown";

export type MppUnusedPrepaidWriteDeps = {
  keepUnusedPrepaid?: typeof keepMppUnusedPrepaid;
};

/** 返金の案内を付ける（送り直しを誘わない）答えか。 */
export function refundsOnRequest(kept: KeptPrepaid): boolean {
  return kept === "recorded" || kept === "unknown";
}

export async function keepMppUnusedPrepaidForPayment(
  verified: MppVerifyOk,
  route: string,
  reason: string,
  mppDeps: MppVerifyDeps,
  deps: MppUnusedPrepaidWriteDeps = {},
): Promise<KeptPrepaid> {
  try {
    const refundable = await (deps.keepUnusedPrepaid ?? keepMppUnusedPrepaid)({
      signature: verified.signature,
      network: verified.network,
      payer: verified.payer,
      recipient: verified.recipient,
      amountAtomic: verified.amount,
      route,
      reason,
    });
    return refundable ? "recorded" : "already_used";
  } catch (err) {
    logServerErrorSafe("mpp_unused_prepaid_record", err);
  }
  try {
    if (!(await (mppDeps.isSignatureUsed ?? isMppSignatureUsed)(verified.signature))) return "not_recorded";
  } catch (err) {
    logServerErrorSafe("mpp_unused_prepaid_read", err);
  }
  return "unknown";
}

function prepaidField(verified: MppVerifyOk, kept: KeptPrepaid) {
  const refund = refundsOnRequest(kept);
  return refund
    ? { status: "unused" as const, transaction: verified.signature, amount: verified.amount, refund: "on_request" as const, contact_url: REFUND_CONTACT_URL }
    : kept === "not_recorded"
      ? { status: "not_used_retry_same_payment" as const, transaction: verified.signature }
      : { status: "already_used" as const, transaction: verified.signature };
}

/** 払った後に答えを作れなかった。支払いの扱いは unusedPrepaidAnswer が prepaid に書く。 */
export function mppAnswerFailed(headers: Record<string, string>): NextResponse {
  return NextResponse.json(
    errorBody({
      error: "temporarily_unavailable",
      message: "vet402 could not make its answer. The prepaid field says what happened to the payment. Do not sign a new payment.",
    }),
    { status: 503, headers: { ...headers, "Retry-After": "1" } },
  );
}

/** 払った後に、答えが時間に間に合わなかった。 */
export function mppTooSlow(headers: Record<string, string>): NextResponse {
  return NextResponse.json(
    errorBody({
      error: "too_slow_retry",
      message: "vet402 ran out of time before it could answer. The prepaid field says what happened to the payment. Do not sign a new payment.",
    }),
    { status: 503, headers: { ...headers, "Retry-After": "1" } },
  );
}

/** 判定を返せなかった MPP の答え。本文に先払いの扱いを足す（決済の額・宛先は変えない）。 */
export async function unusedPrepaidAnswer(
  res: Response,
  verified: MppVerifyOk,
  kept: KeptPrepaid,
  extraHeaders: Record<string, string>,
): Promise<NextResponse> {
  const body = await res.clone().json().catch(() => ({}));
  const refund = refundsOnRequest(kept);
  const prepaid = prepaidField(verified, kept);
  const base = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  if (refund && base.error === "too_slow_retry") base.error = "too_slow";
  const merged = {
    ...base,
    charged: false,
    ...(refund ? { already_paid: true, detail: MPP_UNUSED_PREPAID_DETAIL } : {}),
    prepaid,
  };
  const headers = new Headers(res.headers);
  if (refund) headers.delete("Retry-After");
  headers.delete("content-length");
  headers.delete("Vet402-Signature");
  headers.set("Cache-Control", "no-store");
  headers.set("X-Payment-Status", refund ? "unused_prepaid" : "not_settled");
  for (const [k, v] of Object.entries(extraHeaders)) headers.set(k, v);
  return NextResponse.json(merged, { status: res.status, headers });
}

/** お金は着いたが答えを渡さない理由。返金の行を残し、新しい支払い条件は出さない。 */
export type LandedUnansweredCode = "payment_landed_late" | "transfer_checked_mismatch";

const LANDED_LEADS: Record<LandedUnansweredCode, string> = {
  payment_landed_late: "This transaction landed after its challenge expired, so it returns no answer.",
  transfer_checked_mismatch: "This transaction reached vet402, and no transfer in it has the exact amount of the payment terms, so it returns no answer.",
};

/** 着いたが答えを渡さない支払いの断り。detail に取引を足す。 */
export async function landedLatePrepaidAnswer(
  verified: MppVerifyOk,
  kept: KeptPrepaid,
  extraHeaders: Record<string, string>,
  error: LandedUnansweredCode = "payment_landed_late",
): Promise<NextResponse> {
  const lead = `${LANDED_LEADS[error]} This request took no payment. Do not pay again`;
  // The refund row could not be written, and the transaction is still free: the same header writes it.
  const next = kept === "not_recorded" ? "Send the same Authorization header again so that the refund is recorded" : null;
  const body = errorBody({
    error,
    message: LANDED_LEADS[error],
    charged: false as const,
    already_paid: true,
    detail: next
      ? `${lead}. ${next}. If it keeps failing, ${SUPPORT}. Transaction: ${verified.signature}.`
      : `${lead} and ${SUPPORT}. Transaction: ${verified.signature}.`,
    ...(kept === "already_used" ? {} : { prepaid: prepaidField(verified, kept) }),
  });
  return NextResponse.json(body, {
    status: 409,
    headers: { "Cache-Control": "no-store", ...extraHeaders },
  });
}

export function isMppLandedUnanswered(
  verified: MppVerifyOk | { error: string },
): verified is MppVerifyOk & { error: LandedUnansweredCode } {
  return "error" in verified && Object.hasOwn(LANDED_LEADS, verified.error) && "signature" in verified;
}

/** 返金の行を残してから断る。push と pull・有料チェックと鍵なしの超過分で同じ。 */
export async function refuseLandedUnanswered(
  verified: MppVerifyOk & { error: LandedUnansweredCode },
  route: string,
  mppDeps: MppVerifyDeps,
  deps: MppUnusedPrepaidWriteDeps,
  headers: Record<string, string>,
): Promise<NextResponse> {
  const kept = await keepMppUnusedPrepaidForPayment(verified, route, verified.error, mppDeps, deps);
  return landedLatePrepaidAnswer(verified, kept, headers, verified.error);
}
