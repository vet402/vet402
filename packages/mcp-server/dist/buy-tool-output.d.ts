import type { OrderReading, QuoteReading, BuyRouteDecision, BuyFacts } from "./buy-route.js";
import { type ToolPaymentState } from "./paid-content.js";
import type { BuyToolOutput, BuyNextAction } from "./buy-tool-types.js";
export declare function pickNextAction(state: ToolPaymentState, response: BuyToolOutput["response"]): BuyNextAction;
/** The answer when this call bought nothing, or when it is not known yet. */
export declare function stopOutput(decision: BuyRouteDecision, facts: BuyFacts, quote: QuoteReading, signedNow: boolean | null, notes: string[]): BuyToolOutput;
export declare function protectResponseFromPay(raw: unknown, maxChars: number, env: Record<string, string | undefined>): Promise<NonNullable<BuyToolOutput["response"]> | null>;
/** What this call signed. Null when it cannot be told. */
export declare function spentUsdFromPay(raw: unknown, quote: QuoteReading, signedNow: boolean | null): number | null;
/** The answer after `protect_pay`. */
export declare function protectOutput(o: {
    summaryParts: string[];
    state: ToolPaymentState;
    quote: QuoteReading;
    order: OrderReading;
    raw: unknown;
    response: BuyToolOutput["response"];
    signedNow: boolean | null;
    spent: number | null;
    reasonCodes: string[];
}): BuyToolOutput;
