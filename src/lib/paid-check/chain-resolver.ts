// ============================================================
// paid_check の着金は Pro と同じ USDC の署名窓（validAfter から validBefore までのログ）で読む。
// 入口: createPaidCheckChainResolver。
// ============================================================
import type { ChainResolver } from "@/lib/payments/core/resolve";
import { createProUsdcChainResolver } from "@/lib/billing/pro-usdc-chain-resolver";
import type { ProChainReader } from "@/lib/billing/pro-usdc-confirm";

/**
 * paid_check の着金は Pro と同じ範囲で読む: max(validAfter, validBefore − PRO_USDC_MAX_WINDOW_SEC −
 * PRO_USDC_RANGE_CLOCK_SLACK_SEC) から validBefore + PRO_USDC_CONFIRM_SEC まで（pro-usdc-confirm）。
 * 標準の x402 クライアントは validAfter "0" で署名するので、始まりは validBefore 側から決まる。
 * 付与はしない。答えを返すだけ。
 */
/** budgetMs: 1 回の読みの上限。maxDuration 30 秒の route（鍵なしの超過分）は短くする。 */
export function createPaidCheckChainResolver(chain?: ProChainReader, budgetMs?: number): ChainResolver {
  return createProUsdcChainResolver(chain, budgetMs);
}
