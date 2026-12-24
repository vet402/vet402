import { usdToMicrosFloor } from "./find-buy-ceiling.js";

/** In-process session spend cap in micro-dollars (same idea as MCP tryReserveSessionSpend). */
export type SessionSpendReserve = {
  tryReserve(amountMicros: bigint): boolean;
  release(amountMicros: bigint): void;
};

export function createSessionSpendReserve(capUsd: number): SessionSpendReserve {
  const capMicros = usdToMicrosFloor(Number.isFinite(capUsd) && capUsd > 0 ? capUsd : 10);
  if (capMicros === null) {
    return {
      tryReserve() {
        return false;
      },
      release() {},
    };
  }
  let held = 0n;
  return {
    tryReserve(amountMicros: bigint) {
      if (amountMicros <= 0n) return false;
      if (held + amountMicros > capMicros) return false;
      held += amountMicros;
      return true;
    },
    release(amountMicros: bigint) {
      if (amountMicros <= 0n) return;
      held = held > amountMicros ? held - amountMicros : 0n;
    },
  };
}