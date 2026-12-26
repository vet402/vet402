/** In-process session spend cap in micro-dollars (same idea as MCP tryReserveSessionSpend). */
export type SessionSpendReserve = {
    tryReserve(amountMicros: bigint): boolean;
    release(amountMicros: bigint): void;
};
export declare function createSessionSpendReserve(capUsd: number): SessionSpendReserve;
