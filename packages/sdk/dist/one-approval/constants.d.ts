/** Base Sepolia test USDC (6 decimals). Mainnet chains are intentionally omitted. */
export declare const BASE_SEPOLIA_CHAIN_ID: 84532;
export declare const BASE_SEPOLIA_USDC: "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
/** Uniswap Permit2 on every chain where it is deployed (same address). */
export declare const PERMIT2_ADDRESS: "0x000000000022D473030F116dDEE9F6B43aC78BA3";
/** In units of the token: 5 USDC. */
export declare const MAX_TOTAL_UNITS = "5000000";
export declare const MAX_TERMS_DURATION_MS: number;
/** A permit that is signed and not sent yet can still be sent until this time. Keep it short. */
export declare const MAX_SIG_DEADLINE_MS: number;
export declare const MAX_PURPOSE_LENGTH = 200;
export declare function isAllowedChainToken(chainId: number, token: string): boolean;
