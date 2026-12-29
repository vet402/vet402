/** The longest a payment waits for the balance, all reads together. */
export declare const BALANCE_CHECK_MS = 3000;
/** Next to the other reason codes when the balance could not be read. The payment goes on. */
export declare const BALANCE_UNCHECKED = "balance_unchecked";
/** Why a payment was refused with `payer_insufficient_balance`. Nothing was signed. The amounts are USDC as decimals. */
export type BalanceShortfall = {
    /** CAIP-2 name of the chain. */
    network: string;
    asset: string;
    /** The wallet to add USDC to. */
    address: string;
    balance_usdc: string;
    /** The part of the balance that earlier payments on the spend ledger can still take. */
    held_usdc: string;
    required_usdc: string;
};
/** A balance that was read, and when the read began. */
export type PayerBalance = {
    micros: bigint;
    readAtMs: number;
};
/** Micro-dollars as a decimal with 2 to 6 places. Exact, never rounded. */
export declare function microsToDecimal(micros: bigint): string;
export declare function balanceShortfall(need: {
    network: string;
    asset: string;
    address: string;
    amountMicros: bigint;
}, balance: bigint, held: bigint): BalanceShortfall | null;
/** A CAIP-2 Solana name carries the first 32 characters of the genesis hash of its chain. */
export declare function isGenesisOf(genesis: unknown, network: string): boolean;
export type BalanceSource = {
    chainId: number;
    asset: string;
    address: string;
} | {
    solanaNetwork: string;
    tokenAccount: string;
};
/** Null when the balance could not be read in time, or the RPC is on another chain. Never zero for a failed read. */
export declare function readUsdcBalance(source: BalanceSource, rpcUrl: string, fetchFn: typeof fetch, timeoutMs: number): Promise<bigint | null>;
