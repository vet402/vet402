/**
 * How one purchase is paid: through Protect (the money comes back if nothing is delivered), directly, or not at all.
 * Pure functions. Nothing here signs, reads a file, or talks to a process, and no tool calls it yet.
 *
 * The rules are the rows of {@link BUY_ROUTE_RULES}. The first row that matches decides. Every row that pays names what
 * it needs, and a case that no row matches pays nothing. A row that does not pay says "not_paid" only when neither the
 * order nor the records of this computer hold a payment for what was asked, see {@link knownState}.
 *
 * What Protect answers is read strictly: an unknown value or a missing field becomes "unread" or "unclear", and both
 * end in a row that does not pay.
 */
import type { ToolPaymentState } from "./paid-content.js";
export type OrderState = "none" | "open" | "paid" | "returned" | "unread";
export type OrderReading = {
    state: OrderState;
    paymentInfoHash: string | null;
    /** Set when another order at the same seller is meant. The seller chose this text: never put it into a sentence. */
    other: {
        url: string;
        method: string;
    } | null;
};
export declare const ORDER_UNREAD: OrderReading;
/** Reads an answer of `protect_order`. Anything that is not exactly in the agreed shape is "unread". */
export declare function readProtectOrder(raw: unknown): OrderReading;
/** The reasons of a clear "no". `order_open` is one of them, but it never leads to another way to pay. */
export type QuoteNo = "not_offered" | "amount_out_of_range" | "order_open" | "closed" | "unreadable";
export type QuoteReading = {
    kind: "ok";
    amountUsd: number;
    network: string;
    refundDecidedWithinSec: number;
    requiredKeys: string[] | null;
}
/** `not_set_up`: Protect was never used on this computer, see {@link protectNeverUsed}. Protect itself never says it. */
 | {
    kind: "no";
    reason: QuoteNo | "not_set_up";
} | {
    kind: "unclear";
};
export declare const QUOTE_UNCLEAR: QuoteReading;
/** Reads an answer of `protect_quote`. `maxUsd` is what was asked: an offer above it is not a clear answer. */
export declare function readProtectQuote(raw: unknown, maxUsd: number): QuoteReading;
export type PayReading = {
    /** `ask`: this call signed nothing, so {@link knownState} says what is known of the money. */
    state: "paid" | "may_have_paid" | "ask";
    /** Set when this call signed: the order that has to be read as "returned" before the money counts as back. */
    signedOrder: string | null;
    /** Null when the answer does not say it. */
    signedNow: boolean | null;
    /** `resume_only` found nothing to receive. */
    nothingToResume: boolean;
};
/** Reads an answer of `protect_pay`. No answer, an error and an unknown shape all leave the money open. */
export declare function readProtectPay(raw: unknown): PayReading;
/** What to tell the caller after `protect_pay`. `order` and `earlier` were read after its answer. */
export declare function stateAfterProtectPay(pay: PayReading, order: OrderReading, earlier: ToolPaymentState): ToolPaymentState;
/**
 * How the summary starts, and what was spent, when the caller asked to buy something again and this call signed nothing.
 * `payment_state` can then be "paid" for the earlier purchase, and that must not read as a second one.
 */
export declare function nothingBoughtAgain(buyAgain: string | null, signedNow: boolean | null): {
    summaryStart: string;
    spentUsd: 0;
} | null;
/** Agreed with Protect on 2026-12-30. All four have to hold. */
export type ProtectNeverUsedFacts = {
    /** The spend ledger is on and was read. */
    ledgerRead: boolean;
    /** Rows of the ledger with the tool `protect_pay`, in any state. */
    protectRows: number;
    /** A Protect config was given to this server. True also when it cannot be read, is broken, or its process does not start. */
    configGiven: boolean;
    /** The mark `protect-used` is there, or could not be looked for. It is made before the first order and never removed. */
    usedMark: boolean;
};
export declare function protectNeverUsed(f: ProtectNeverUsedFacts): boolean;
/** What to go by when Protect was not asked. With one condition missing, it counts as an order that could not be read. */
export declare function readingsWithoutProtect(f: ProtectNeverUsedFacts): {
    order: OrderReading;
    quote: QuoteReading;
};
export type BuyVerdict = "allow" | "warn" | "no_record" | "block" | "not_checked";
export type BuyFacts = {
    ledger: "ok" | "off" | "unreadable";
    walletReady: boolean;
    /** Protect pays from the wallet of this server. True when Protect was never used. */
    sameWallet: boolean;
    order: OrderReading;
    /** The order and the records were read again after `resume_other` or `resume_and_read`. It happens once in one purchase. */
    readAgain: boolean;
    /** The `payment_info_hash` of an earlier answer, when the caller wants to buy that again. */
    buyAgain: string | null;
    /** The newest purchase of this request on the spend ledger that is settled and was not made by Protect, as its `payment_info_hash`. */
    boughtBefore: string | null;
    /** What `earlierPaymentState` says of this request. Leave it "may_have_paid" when that could not be read. */
    earlier: ToolPaymentState;
    verdict: BuyVerdict;
    /** Leave it {@link QUOTE_UNCLEAR} until Protect was asked. */
    quote: QuoteReading;
    /** The request has a body or headers. `protect_pay` takes neither. */
    needsBodyOrHeaders: boolean;
    refund: "preferred" | "required" | "not_needed";
};
/**
 * The three that resume call `protect_pay` with `resume_only`, and buy nothing.
 * - `resume`: for the content of the order that was asked for. It goes to the caller.
 * - `resume_other`: for an order that stands in the way, in `order.other` or at the same URL without a body and headers.
 *   Its content is not what was asked for. Then read `protect_order` and the records again and decide with `readAgain`.
 * - `resume_and_read`: Protect closes the ledger row of an order that is over. Then read and decide in the same way.
 */
export type BuyAction = "protect" | "direct" | "resume" | "resume_other" | "resume_and_read" | "stop";
export type BuyRouteRule = {
    id: string;
    when: (f: BuyFacts) => boolean;
    act: BuyAction | ((f: BuyFacts) => BuyAction);
    /** `answer`: the answer of the action says it. `known`: {@link knownState}. */
    state: "answer" | "known" | "paid" | "may_have_paid" | ((f: BuyFacts) => "answer" | "known" | "may_have_paid");
    reason: (f: BuyFacts) => string;
};
/**
 * What is known of the money for what was asked, before anything new is signed. `earlierPaymentState` alone is not
 * enough: it says "not_paid" of a purchase whose answer was delivered, and it does not see an order that has no row.
 */
export declare function knownState(order: OrderReading, earlier: ToolPaymentState): ToolPaymentState;
/** {@link knownState}, and a purchase that was paid directly and has its answer is "paid" too. */
export declare function knownOf(f: Pick<BuyFacts, "order" | "earlier" | "boughtBefore">): ToolPaymentState;
/** `buy_again` names the newest purchase that was paid directly. */
export declare const buysDirectAgain: (f: BuyFacts) => boolean;
/** S8_IMPL_DESIGN.md §2, in its order. */
export declare const BUY_ROUTE_RULES: readonly BuyRouteRule[];
export type BuyRouteDecision = {
    act: BuyAction;
    /** The `id` of the row that decided. */
    rule: string;
    /** `answer`: only the answer of the action says it, so there is nothing to tell the caller before that. */
    state: ToolPaymentState | "answer";
    /** A fixed sentence. Nothing that a seller chose is in it. */
    reason: string;
};
/** `rules` is for tests that take one row out. */
export declare function chooseBuyRoute(f: BuyFacts, rules?: readonly BuyRouteRule[]): BuyRouteDecision;
