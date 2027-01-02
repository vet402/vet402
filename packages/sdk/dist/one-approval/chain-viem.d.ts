import { type PublicClient, type WalletClient } from "viem";
import type { JobChain } from "./run.js";
import type { ValidatedOneApprovalTerms } from "./types.js";
/**
 * Reads and sends through viem. `walletClient` holds the spender's account. `confirmations` counts the block
 * of the transaction itself, so 1 is the lowest.
 */
export declare function chainOf(input: {
    publicClient: PublicClient;
    walletClient: WalletClient;
    terms: ValidatedOneApprovalTerms;
    confirmations: bigint;
}): JobChain;
