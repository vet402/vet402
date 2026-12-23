// ============================================================
// Pro のチェーン照合（署名窓・reserved_block なし）を芯の ChainResolver に載せる。
// 入口: createProUsdcChainResolver。
// ============================================================
import type { ChainAuthorization, ChainResolution, ChainResolver } from "@/lib/payments/core/resolve";
import type { FailureReason } from "@/lib/payments/core/machine";
import { resolveProUsdcAuthorization, type ProChainReader, type ProFailReason } from "./pro-usdc-confirm";

function mapFailed(reason: ProFailReason): FailureReason {
  if (reason === "expired_unused" || reason === "canceled") return reason;
  return "used_elsewhere";
}

/** Pro のチェーン照合（署名窓・reserved_block なし）を芯の ChainResolver に載せる。 */
export function createProUsdcChainResolver(chain?: ProChainReader, budgetMs = 15_000): ChainResolver {
  return {
    async resolve(a: ChainAuthorization): Promise<ChainResolution> {
      const decided = await resolveProUsdcAuthorization(
        {
          payer: a.payer as `0x${string}`,
          nonce: a.nonce as `0x${string}`,
          payTo: a.payTo,
          amountAtomic: a.valueAtomic,
          validAfterSec: a.validAfter,
          validBeforeSec: a.validBefore,
        },
        { chain, budgetMs },
      );
      if (decided.kind === "settled") return { kind: "settled", tx: decided.tx };
      if (decided.kind === "failed") return { kind: "failed", reason: mapFailed(decided.reason) };
      if (decided.reason === "open") return { kind: "open" };
      return { kind: "pending", reason: decided.reason };
    },
  };
}