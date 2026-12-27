// ============================================================
// MPP の先払いで判定を返せなかった時の共通処理（paid/check push と鍵なし超過の両方）。
// 入口: keepMppUnusedPrepaidForPayment・unusedPrepaidAnswer・landedLatePrepaidAnswer・MPP_UNUSED_PREPAID_DETAIL。
// ============================================================
import { NextResponse } from "next/server";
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

/** payment_landed_late: 返金の行を残し、今の断りの detail に取引を足す。 */
export async function landedLatePrepaidAnswer(
  verified: MppVerifyOk,
  kept: KeptPrepaid,
  extraHeaders: Record<string, string>,
): Promise<NextResponse> {
  const lead = "This transaction landed after its challenge expired, so it returns no answer. This request took no payment. Do not pay again";
  // The refund row could not be written, and the transaction is still free: the same header writes it.
  const next = kept === "not_recorded" ? "Send the same Authorization header again so that the refund is recorded" : null;
  const body = {
    error: "payment_landed_late",
    charged: false as const,
    already_paid: true,
    detail: next
      ? `${lead}. ${next}. If it keeps failing, ${SUPPORT}. Transaction: ${verified.signature}.`
      : `${lead} and ${SUPPORT}. Transaction: ${verified.signature}.`,
    ...(kept === "already_used" ? {} : { prepaid: prepaidField(verified, kept) }),
  };
  return NextResponse.json(body, {
    status: 409,
    headers: { "Cache-Control": "no-store", ...extraHeaders },
  });
}

export type MppVerifyWithLate = MppVerifyOk | { error: string } | (MppVerifyOk & { error: "payment_landed_late" });

export function isMppLandedLate(
  verified: MppVerifyOk | { error: string },
): verified is MppVerifyOk & { error: "payment_landed_late" } {
  return "error" in verified && verified.error === "payment_landed_late" && "signature" in verified;
}
