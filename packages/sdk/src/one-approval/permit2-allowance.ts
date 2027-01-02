import { MAX_TERMS_DURATION_MS, MAX_TOTAL_UNITS } from "./constants.js";

export const UINT48_MAX = (1n << 48n) - 1n;
/** Permit2: this amount never decreases in transferFrom. */
export const PERMIT2_UNLIMITED = (1n << 160n) - 1n;
export const MAX_NONCE_JUMP = 65535;
const MAX_TOTAL = BigInt(MAX_TOTAL_UNITS);

export function clockOk(nowMs: number): boolean {
  return (
    Number.isSafeInteger(nowMs) &&
    nowMs > 0 &&
    nowMs <= Number.MAX_SAFE_INTEGER - MAX_TERMS_DURATION_MS
  );
}

/** Live finite remainder. Unlimited, zero, and expired are not a remainder. */
export function finiteLiveAmount(
  amount: bigint,
  expirationSec: bigint,
  nowMs: number,
): bigint | null {
  if (!clockOk(nowMs)) return null;
  if (amount <= 0n || amount >= PERMIT2_UNLIMITED) return null;
  const expSec = typeof expirationSec === "bigint" ? expirationSec : BigInt(expirationSec);
  if (expSec <= 0n || expSec > UINT48_MAX) return null;
  if (BigInt(nowMs) >= expSec * 1000n) return null;
  return amount;
}

export function remainingUnits(total: bigint, spent: bigint): bigint | null {
  if (total <= 0n || total > MAX_TOTAL) return null;
  if (spent < 0n || spent > total) return null;
  return total - spent;
}