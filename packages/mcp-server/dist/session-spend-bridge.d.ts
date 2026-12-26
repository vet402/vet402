import type { SessionSpendReserve } from "@vet402/sdk";
/**
 * Same in-process session cap as {@link tryReserveSessionSpendMicros}, for SDK `sessionSpend` on find-and-buy.
 */
export declare function mcpSessionSpendBridge(sessionMaxUsdRaw: string | undefined): SessionSpendReserve;
