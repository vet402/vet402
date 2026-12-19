import type * as Web3 from "@solana/web3.js";
export declare function findProgramAddressSync(web3: typeof Web3, seeds: readonly Uint8Array[], programId: Web3.PublicKey): [Web3.PublicKey, number];
export declare function asRecentBlockhash(blockhash: string): Web3.Blockhash;
