import type { SessionSpendReserve } from "@vet402/sdk";
import {
  releaseSessionSpendMicros,
  sessionCapUsd,
  tryReserveSessionSpendMicros,
} from "./policy-env.js";

/**
 * Same in-process session cap as {@link tryReserveSessionSpendMicros}, for SDK `sessionSpend` on find-and-buy.
 */
export function mcpSessionSpendBridge(sessionMaxUsdRaw: string | undefined): SessionSpendReserve {
  const cap = sessionCapUsd(sessionMaxUsdRaw);
  return {
    tryReserve(amountMicros: bigint) {
      if (amountMicros <= 0n) return false;
      return tryReserveSessionSpendMicros(amountMicros, cap);
    },
    release(amountMicros: bigint) {
      if (amountMicros <= 0n) return;
      releaseSessionSpendMicros(amountMicros);
    },
  };
}