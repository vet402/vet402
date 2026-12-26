import { releaseSessionSpendMicros, sessionCapUsd, tryReserveSessionSpendMicros, } from "./policy-env.js";
/**
 * Same in-process session cap as {@link tryReserveSessionSpendMicros}, for SDK `sessionSpend` on find-and-buy.
 */
export function mcpSessionSpendBridge(sessionMaxUsdRaw) {
    const cap = sessionCapUsd(sessionMaxUsdRaw);
    return {
        tryReserve(amountMicros) {
            if (amountMicros <= 0n)
                return false;
            return tryReserveSessionSpendMicros(amountMicros, cap);
        },
        release(amountMicros) {
            if (amountMicros <= 0n)
                return;
            releaseSessionSpendMicros(amountMicros);
        },
    };
}
