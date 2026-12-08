// 鍵なしの「払った後」その2: 財布ごとの月の受け取り記録（UTC の暦月・届いた／届いていない／判定不能の内訳）。
import type { NextRequest } from "next/server";
import { productionWalletMonthDeps } from "@/lib/after-pay/wallet-month-deps";
import { handleWalletMonth } from "@/lib/after-pay/wallet-month-handle";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

export const dynamic = "force-dynamic";
export const maxDuration = 20;

export async function GET(request: NextRequest): Promise<Response> {
  return handleWalletMonth(request, productionWalletMonthDeps);
}
const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
