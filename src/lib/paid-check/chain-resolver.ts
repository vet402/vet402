// ============================================================
// paid_check の着金は Pro と同じ USDC の署名窓（validAfter から validBefore までのログ）で読む。
// 入口: createPaidCheckChainResolver。
// ============================================================
import type { ChainResolver } from "@/lib/payments/core/resolve";
import { createProUsdcChainResolver } from "@/lib/billing/pro-usdc-chain-resolver";
import type { ProChainReader } from "@/lib/billing/pro-usdc-confirm";

/**
 * paid_check の着金は Pro と同じ USDC の署名窓（validAfter から validBefore までのログ）で読む。
 * 付与はしない。答えを返すだけ。
 */
export function createPaidCheckChainResolver(chain?: ProChainReader): ChainResolver {
  return createProUsdcChainResolver(chain);
}
