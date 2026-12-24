import type { SessionSpendReserve } from "@vet402/sdk";
import { releaseSessionSpend, sessionCapUsd, tryReserveSessionSpend } from "./policy-env.js";

/** Mirror packages/sdk/src/find-buy-ceiling.ts maxUsdForMicrosCap (not re-exported from SDK index). */
function maxUsdForMicrosCap(maxMicros: bigint): number {
  const usd = Number(maxMicros) / 1_000_000;
  const back = usdToMicrosFloor(usd);
  if (back === maxMicros) return usd;
  if (maxMicros <= 0n) return 0;
  return Number(maxMicros - 1n) / 1_000_000;
}

function usdToMicrosFloor(usd: number): bigint | null {
  if (!Number.isFinite(usd) || usd <= 0) return null;
  const micros = usd * 1_000_000;
  if (!Number.isFinite(micros) || micros > Number.MAX_SAFE_INTEGER) return null;
  const m = Math.floor(micros);
  if (m < 1) return null;
  return BigInt(m);
}

/**
 * Same in-process session cap as {@link tryReserveSessionSpend}, for SDK `sessionSpend` on find-and-buy.
 */
export function mcpSessionSpendBridge(sessionMaxUsdRaw: string | undefined): SessionSpendReserve {
  const cap = sessionCapUsd(sessionMaxUsdRaw);
  return {
    tryReserve(amountMicros: bigint) {
      if (amountMicros <= 0n) return false;
      return tryReserveSessionSpend(maxUsdForMicrosCap(amountMicros), cap);
    },
    release(amountMicros: bigint) {
      if (amountMicros <= 0n) return;
      releaseSessionSpend(maxUsdForMicrosCap(amountMicros));
    },
  };
}