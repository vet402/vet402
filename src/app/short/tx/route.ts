// ============================================================
// https://vet402.com/tx/<網>/<取引>（2026-12-28）。POST /api/v1/after-pay と同じ枠（桶 after-pay）を 1 回使い、同じ関数で読む。
// 網が無い時は、形か vet402 の索引で 1 つに決まる時だけ読む。決まらなければ RPC を使わず、網の候補を 200 で返す
// （Claude Code の WebFetch は 400 の本文を AI に見せない。2026-12-28 実測。言えた事は「網を書いて」なので誤りの番号にしない）。
// ============================================================
import type { NextRequest } from "next/server";
import { productionAfterPayAnswerDeps } from "@/lib/after-pay/deps";
import type { AfterPayResult } from "@/lib/after-pay/check";
import { afterPayGate, answerAfterPay } from "@/lib/after-pay/handle";
import { keylessAfterPayPerMinute } from "@/lib/api/keyless-limits";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { publicReadOptionsResponse } from "@/lib/api/public-read-cors";
import { settlementTxMessage } from "@/lib/payment-proof/chain";
import { networkByForm } from "@/lib/short-url/parse";
import { shortUrlRefusalText } from "@/lib/short-url/refusal";
import { retryAfterOf, shortBody, shortTargetOf, shortText } from "@/lib/short-url/response";
import { SHORT_TX_UNAVAILABLE_TEXT, shortTxInvalidText, shortTxLimitText, shortTxNetworkText, shortTxText } from "@/lib/short-url/tx-answer";
import { networkOfIndexedTx } from "@/lib/short-url/tx-network";

export const dynamic = "force-dynamic";
export const maxDuration = 20;

export async function GET(request: NextRequest): Promise<Response> {
  const { target, dropped } = shortTargetOf(request);
  if (target?.kind !== "tx") {
    return shortText(400, shortUrlRefusalText(target?.kind === "refused" ? target.reason : "tx_form"), null);
  }
  const gate = await afterPayGate(request);
  if (!gate.ok) {
    if (gate.response.status !== 429) return shortText(503, SHORT_TX_UNAVAILABLE_TEXT, gate.response.headers, { "Retry-After": "30" });
    const wait = retryAfterOf(gate.response, 60);
    return shortText(429, shortTxLimitText(keylessAfterPayPerMinute(), wait), gate.response.headers, { "Retry-After": String(wait) });
  }
  const { transaction } = target;
  const formed = target.network === null ? networkByForm(transaction) : null;
  const network = target.network ?? formed ?? (await networkOfIndexedTx(transaction));
  if (network === null) return shortText(200, shortTxNetworkText(transaction), new Headers(gate.headers));

  const res = await answerAfterPay({ network, transaction }, gate, productionAfterPayAnswerDeps);
  if (res.status === 400) return shortText(400, shortTxInvalidText(settlementTxMessage(network)), res.headers);
  const body = res.status === 200 ? ((await shortBody(res)) as AfterPayResult | null) : null;
  if (!body) return shortText(503, SHORT_TX_UNAVAILABLE_TEXT, res.headers, { "Retry-After": "30" });
  return shortText(200, shortTxText(body, { network, transaction }, target.network !== null ? null : formed ? "form" : "index", dropped), res.headers);
}

export function OPTIONS() {
  return publicReadOptionsResponse();
}
const __disallowed = exportDisallowedMethodHandlers(["GET", "OPTIONS"]);
export const { POST, PUT, PATCH, DELETE } = __disallowed;
export const HEAD = headFromGet(GET);
