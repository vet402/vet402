// 鍵なしの「払った後」その3: 1 件の払いの返金の根拠（tx・払い先・URL・その払いの判定・証拠の場所）。返金はしない。
import type { NextRequest } from "next/server";
import { productionRefundBasisDeps } from "@/lib/after-pay/wallet-month-deps";
import { handleRefundBasis } from "@/lib/after-pay/wallet-month-handle";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";

export const dynamic = "force-dynamic";
export const maxDuration = 20;

export async function POST(request: NextRequest): Promise<Response> {
  return handleRefundBasis(request, productionRefundBasisDeps);
}
const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
