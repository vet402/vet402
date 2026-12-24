/** In-process session spend cap (same shape as MCP policy-env tryReserveSessionSpend). */
export type SessionSpendReserve = {
  tryReserve(amountUsd: number): boolean;
  release(amountUsd: number): void;
};

export function createSessionSpendReserve(capUsd: number): SessionSpendReserve {
  let held = 0;
  const cap = Number.isFinite(capUsd) && capUsd > 0 ? capUsd : 10;
  return {
    tryReserve(amountUsd: number) {
      if (!Number.isFinite(amountUsd) || amountUsd <= 0) return false;
      if (held + amountUsd > cap + 1e-9) return false;
      held += amountUsd;
      return true;
    },
    release(amountUsd: number) {
      if (!Number.isFinite(amountUsd) || amountUsd <= 0) return;
      held = Math.max(0, held - amountUsd);
    },
  };
}