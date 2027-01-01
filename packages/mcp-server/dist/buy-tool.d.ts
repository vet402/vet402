import { BuyInputError, validateBuyBody } from "./buy-tool-state.js";
import type { BuyToolDeps, BuyToolInput, BuyToolOutput } from "./buy-tool-types.js";
export type { BuyRefund, BuyNextAction, BuyRoute, BuyRefundState, BuyToolInput, BuyToolOutput, BuyToolDeps } from "./buy-tool-types.js";
export { BuyInputError, validateBuyBody };
export { resetBuyToolStateForTests } from "./buy-tool-state.js";
export { protectUsedMarkPath } from "./buy-journal.js";
/**
 * Two calls that are the same in every input share one answer. Two for the same request with other limits go one after
 * the other: each decides by its own limits, and the second one sees what the first one did.
 */
export declare function runBuyTool(input: BuyToolInput, deps: BuyToolDeps): Promise<BuyToolOutput>;
/**
 * For the other tools of this server that pay: the answer of an earlier `buy` for the same request that did not reach
 * the caller, or that is still awaited. When there is one, give it back and pay nothing. Null when the entry is off.
 */
export declare function takeUndeliveredBuyAnswer(input: {
    url: string;
    method?: string;
    body?: string;
    headers?: Record<string, string>;
}, env: Record<string, string | undefined>): BuyToolOutput | null;
