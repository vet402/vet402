// ============================================================
// MPP（Solana）の払い終えた取引で、払った人が必ず答えを受け取れるようにする（2026-12-23）。
// 入口: takeMppAnswerSlot（回数と対象）・claimOrResend（初回か再送か）・mppRefusal・mppCheckRefusal（支払い条件を付けない断り）。
// 呼び手: paid-check/handler.ts（push・pull）と keyless-daily/overage-payment.ts（push）。
//
// 取引の署名は公開で、第三者も自分の challenge に付けて送れる。払った人がどちらかは分からないので、先に来た人だけに
// 答えると、払った人が受け取れない。そこで x402 の再送と同じく、取引ごと・呼び手（IP）ごとに回数と時間を限って返す。
// - 対象（URL）は呼び手ごとに 1 つ。先に来た第三者の対象に縛ると、払った人が締め出される。
// - 取引ごとの総数にも上限を置き、1 つの取引が何回でも使える物にならないようにする。
// - mppx は 402 に条件があると自分で払い直す（既定で 3 回まで）。お金が動いた後の断りに条件を付けない。
// ============================================================
import { NextResponse, type NextRequest } from "next/server";
import { errorBody } from "@/lib/api/error-body";
import { checkSellerCacheKeyParts } from "@/lib/api/check-seller-cache";
import { httpsUrlValidationError } from "@/lib/mcp/schemas";
import { createHash } from "node:crypto";
import { consumeIpRateLimit, getClientIp, holdIpRateLimitValue, refundIpRateLimit, releaseIpRateLimitValue } from "@/lib/api/ip-rate-limit";
import { ipCounterKey } from "@/lib/decision/lookup-caller";
import { nextStepFor } from "@/lib/x402/next-step";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { PAID_CHECK_CHALLENGE_TTL_MS } from "./config";
import { claimMppSignature, isMppSignatureUsed, isMppUnusedPrepaid, takeMppUnusedPrepaid } from "./ledger";
import type { MppVerifyDeps } from "./mpp-verify";
import { MPP_BLOCK_TIME_SLACK_MS, MPP_RESEND_WINDOW_MS } from "./mpp-window";

/** 1 つの取引で 1 人の呼び手が受け取れる答えの回数（x402 の RESEND_LIMIT と同じ）。 */
export const MPP_ANSWERS_PER_CALLER = 10;
/** 1 つの取引で渡す答えの総数。使い切るには 20 人分の呼び手（IP）が要る。 */
export const MPP_ANSWERS_PER_TX = 200;
/** 取引が使える間じゅう数える。challenge は着地の時刻 + 誤差より後には発行できない。 */
const COUNT_WINDOW_MS = MPP_RESEND_WINDOW_MS + PAID_CHECK_CHALLENGE_TTL_MS + 3 * MPP_BLOCK_TIME_SLACK_MS;

type RefusalCode =
  | "signature_reused"
  | "payment_bound_to_another_request"
  | "resend_limit_reached"
  | "resend_window_over"
  | "payment_landed_late"
  | "payment_pending"
  | "temporarily_unavailable";

const SUPPORT = "send the transaction signature to support@vet402.com";
const REFUSALS: Record<RefusalCode, { status: number; charged: false | "unknown"; message: string; detail: string; retryAfter?: number }> = {
  signature_reused: { status: 409, charged: false, message: "This transaction was already used, so it returns no answer.", detail: nextStepFor("signature_reused")! },
  payment_bound_to_another_request: {
    status: 409,
    charged: false,
    message: "This transaction already returned an answer to this caller for another request.",
    detail: `This transaction already returned an answer to this caller for another request. This request took no payment. Send the first request again to read that answer. If you paid and no answer reached you, do not pay again and ${SUPPORT}.`,
  },
  resend_limit_reached: {
    status: 429,
    charged: false,
    message: "This transaction has returned its answer as many times as vet402 allows.",
    detail: `This transaction has returned its answer as many times as vet402 allows. This request took no payment. If you paid and no answer reached you, do not pay again and ${SUPPORT}.`,
  },
  resend_window_over: {
    status: 410,
    charged: false,
    message: "The time in which this transaction returns its answer is over.",
    detail: `A transaction returns its answer until 24 hours after its challenge expires, and that time is over. This request took no payment. If no answer reached you, do not pay again and ${SUPPORT}.`,
  },
  payment_landed_late: {
    status: 409,
    charged: false,
    message: "This transaction landed after its challenge expired, so it returns no answer.",
    detail: `This transaction landed after its challenge expired, so it returns no answer. This request took no payment. Do not pay again and ${SUPPORT}.`,
  },
  payment_pending: {
    status: 503,
    charged: "unknown",
    message: "vet402 cannot see this transaction as final yet.",
    detail: "vet402 cannot see this transaction as final yet. Do not pay again. Send the same Authorization header again after Retry-After.",
    retryAfter: 5,
  },
  temporarily_unavailable: {
    status: 503,
    charged: "unknown",
    message: "vet402 cannot read its payment records right now.",
    detail: "vet402 cannot read its payment records right now. Do not pay again. Send the same Authorization header again after Retry-After.",
    retryAfter: 5,
  },
};

/** お金が動いた後かもしれない MPP の断り。支払い条件（WWW-Authenticate・PAYMENT-REQUIRED・accepts）は付けない。 */
export function mppRefusal(
  code: RefusalCode,
  headers: Record<string, string>,
  extra: { reason?: string; signature?: string; retryAfter?: number } = {},
): NextResponse {
  const { status, charged, message, detail, retryAfter: usual } = REFUSALS[code];
  const { retryAfter = usual, ...body } = extra;
  return NextResponse.json(
    errorBody({ error: code, message, charged, ...(charged === false ? { already_paid: true } : {}), ...body, detail }),
    { status, headers: { ...headers, ...(retryAfter ? { "Retry-After": String(retryAfter) } : {}) } },
  );
}

/** 払ったのに、まだ見えていないだけかもしれない理由。 */
const MAY_HAVE_PAID = new Set(["tx_not_confirmed", "tx_not_found", "solana_verify_failed", "solana_rpc_unconfigured"]);

/** 検査が通らなかった理由のうち、支払い条件を付けてはいけない物の答え。ほかは null（今までの 402）。 */
export function mppCheckRefusal(error: string, headers: Record<string, string>, signature?: string): NextResponse | null {
  if (error === "resend_window_over" || error === "payment_landed_late") return mppRefusal(error, headers);
  return MAY_HAVE_PAID.has(error) ? mppRefusal("payment_pending", headers, { reason: error, signature }) : null;
}

const bucket = (name: string, ...parts: string[]) =>
  `mpp-${name}:${createHash("sha256").update(parts.join("|")).digest("hex")}`;

export type MppAnswerSlot = { ok: true; giveBack: () => Promise<void> } | { ok: false; refusal: NextResponse };

/** paid/check の MPP 再送で、有料チェックと同じ正規化の売り手なら同じ対象に結び付ける（vet402 側の余分な query だけの違いでは 409 にしない）。 */
export function mppPaidCheckAnswerTarget(request: NextRequest): string {
  const raw = request.nextUrl.searchParams.get("url");
  if (!raw || httpsUrlValidationError(raw)) {
    return `${request.nextUrl.origin}${request.nextUrl.pathname}${request.nextUrl.search}`;
  }
  const method = request.nextUrl.searchParams.get("method") ?? undefined;
  const network = request.nextUrl.searchParams.get("network") ?? undefined;
  const parts = checkSellerCacheKeyParts(raw, method, network);
  if (!parts) return `${request.nextUrl.origin}${request.nextUrl.pathname}${request.nextUrl.search}`;
  return `${parts[0]}\0${parts[1]}\0${parts[2]}`;
}

/**
 * この呼び手に、この取引で、この対象の答えを渡してよいか。答えを渡せなかったら giveBack で戻す。
 * 生の IP・取引の署名・URL は残さない（hash だけ）。
 */
export async function takeMppAnswerSlot(
  request: NextRequest,
  signature: string,
  target: string,
  headers: Record<string, string>,
): Promise<MppAnswerSlot> {
  const caller = ipCounterKey(getClientIp(request) ?? "unknown");
  const targetKey = bucket("target", signature, caller);
  const callerKey = bucket("caller", signature, caller);
  const mine = Math.max(1, createHash("sha256").update(target).digest().readUInt32BE(0) & 0x7fffffff);
  const taken: string[] = [];
  const giveBack = async () => {
    for (const key of taken.splice(0)) await refundIpRateLimit(key).catch((err) => logServerErrorSafe("mpp_slot_refund", err));
    // 答えを 1 回も渡していなければ、同じ取引で別の対象を聞ける。
    await releaseIpRateLimitValue(targetKey, mine, callerKey);
  };
  const refuse = async (code: RefusalCode, retryAfter?: number): Promise<MppAnswerSlot> => {
    await giveBack();
    return { ok: false, refusal: mppRefusal(code, headers, { retryAfter }) };
  };

  // 対象は、数えるより先に 1 文で決める。同時に別の対象を送っても、通るのは先に結ばれた 1 つだけ。
  const held = await holdIpRateLimitValue(targetKey, mine, COUNT_WINDOW_MS);
  if (held === null) return { ok: false, refusal: mppRefusal("temporarily_unavailable", headers) };
  if (held !== mine) return { ok: false, refusal: mppRefusal("payment_bound_to_another_request", headers) };
  for (const [key, limit] of [[callerKey, MPP_ANSWERS_PER_CALLER], [bucket("tx", signature), MPP_ANSWERS_PER_TX]] as const) {
    const used = await consumeIpRateLimit(key, limit, COUNT_WINDOW_MS);
    if (used.unavailable) return refuse("temporarily_unavailable");
    if (!used.allowed) return refuse("resend_limit_reached", used.retryAfter);
    taken.push(key);
  }
  return { ok: true, giveBack };
}

/**
 * 答えができた後に呼ぶ。settled = この要求が使った（台帳に 1 行。返金前の行を消して使った時も）、resent = もう使われている（台帳に足さない）、
 * unused_prepaid = 返金した・返金の手続きに入った取引（答えと返金の両方は渡さない）、unreadable = 記録を読めない。
 */
export async function claimOrResend(
  signature: string,
  deps: Pick<MppVerifyDeps, "claimSignature" | "isSignatureUsed" | "isUnusedPrepaid" | "takeUnusedPrepaid">,
): Promise<"settled" | "resent" | "unused_prepaid" | "unreadable"> {
  try {
    if (await (deps.claimSignature ?? claimMppSignature)(signature)) return "settled";
    // 答えを返せず返金を待つ行。第三者が答えの出ない問いに先に使っても、払った人は答えを受け取れる。
    if (await (deps.takeUnusedPrepaid ?? takeMppUnusedPrepaid)(signature)) return "settled";
    if (await (deps.isUnusedPrepaid ?? isMppUnusedPrepaid)(signature)) return "unused_prepaid";
    return (await (deps.isSignatureUsed ?? isMppSignatureUsed)(signature)) ? "resent" : "unreadable";
  } catch (err) {
    logServerErrorSafe("mpp_claim", err);
    return "unreadable";
  }
}
