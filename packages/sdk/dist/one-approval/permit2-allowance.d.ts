export declare const UINT48_MAX: bigint;
/** Permit2: this amount never decreases in transferFrom. */
export declare const PERMIT2_UNLIMITED: bigint;
export declare const MAX_NONCE_JUMP = 65535;
export declare function clockOk(nowMs: number): boolean;
/** Live finite remainder. Unlimited, zero, and expired are not a remainder. */
export declare function finiteLiveAmount(amount: bigint, expirationSec: bigint, nowMs: number): bigint | null;
export declare function remainingUnits(total: bigint, spent: bigint): bigint | null;
