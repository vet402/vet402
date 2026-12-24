/** In-process session spend cap (same shape as MCP policy-env tryReserveSessionSpend). */
export type SessionSpendReserve = {
    tryReserve(amountUsd: number): boolean;
    release(amountUsd: number): void;
};
export declare function createSessionSpendReserve(capUsd: number): SessionSpendReserve;
