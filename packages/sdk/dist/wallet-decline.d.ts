/**
 * True when a wallet error says that the owner declined, so no signature exists: EIP-1193 code 4001, or the ethers code
 * ACTION_REJECTED, on the error or on one it wraps. Any other error leaves open whether the wallet signed.
 */
export declare function walletDeclined(error: unknown): boolean;
