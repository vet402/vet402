/** A chain answer that cannot be read. Never the same as "there is no payment". */
export declare class Unreadable extends Error {
}
export declare function hex(v: unknown): bigint;
export declare function num(v: unknown): number;
export declare const quantity: (n: number) => string;
export declare const topic: (address: string) => string;
export type Log = {
    address: string;
    topics: string[];
    data: unknown;
    index: number;
    tx: string;
    block: number;
};
export declare function readLog(v: unknown): Log;
/**
 * The token transfer that settled one authorization, from the receipt of transaction `tx`. Undefined when that
 * transaction is not there, failed, or did not use the authorization. Throws `Unreadable` when it cannot be told.
 */
export declare function settledTransfer(receipt: unknown, tx: string, by: {
    asset: string;
    payer: string;
    nonce: string;
}): Log | undefined;
