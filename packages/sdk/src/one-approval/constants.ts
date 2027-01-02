/** Base Sepolia test USDC (6 decimals). Mainnet chains are intentionally omitted. */
export const BASE_SEPOLIA_CHAIN_ID = 84532 as const;

export const BASE_SEPOLIA_USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e" as const;

/** Uniswap Permit2 on every chain where it is deployed (same address). */
export const PERMIT2_ADDRESS = "0x000000000022D473030F116dDEE9F6B43aC78BA3" as const;

/** In units of the token: 5 USDC. */
export const MAX_TOTAL_UNITS = "5000000";

export const MAX_TERMS_DURATION_MS = 7 * 24 * 60 * 60 * 1000;

/** A permit that is signed and not sent yet can still be sent until this time. Keep it short. */
export const MAX_SIG_DEADLINE_MS = 15 * 60 * 1000;

export const MAX_PURPOSE_LENGTH = 200;

const CHAIN_TOKEN_TABLE: ReadonlyMap<number, readonly string[]> = new Map([
  [BASE_SEPOLIA_CHAIN_ID, [BASE_SEPOLIA_USDC.toLowerCase()]],
]);

export function isAllowedChainToken(chainId: number, token: string): boolean {
  const allowed = CHAIN_TOKEN_TABLE.get(chainId);
  if (!allowed) return false;
  return allowed.includes(token.toLowerCase());
}
