// 鍵なしの「払った後」の確かめ。支払いの事実・払い先の照合・vet402 の購入記録・返金を求める根拠の要約を返す。
import type { NextRequest } from "next/server";
import { productionAfterPayAnswerDeps } from "@/lib/after-pay/deps";
import { handleAfterPay } from "@/lib/after-pay/handle";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";

export const dynamic = "force-dynamic";
export const maxDuration = 20;

export async function POST(request: NextRequest): Promise<Response> {
  return handleAfterPay(request, productionAfterPayAnswerDeps);
}
const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
