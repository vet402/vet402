import type { SpendLedgerCallStart } from "@vet402/sdk";
import type { BuyFacts, BuyVerdict, OrderReading, QuoteReading, ProtectNeverUsedFacts } from "./buy-route.js";
import { type SpendLedgerSetup } from "./spend-ledger-env.js";
import { type SafePaySigner } from "./safe-pay-tool.js";
import type { ToolPaymentState } from "./paid-content.js";
import type { BuyToolDeps, BuyToolInput } from "./buy-tool-types.js";
import type { ProtectChild } from "./protect-child.js";
export type BuySnapshot = {
    method: string;
    maxUsd: number;
    maxChars: number;
    setup: SpendLedgerSetup;
    signer: SafePaySigner | null;
    neverFacts: ProtectNeverUsedFacts;
    child: ProtectChild | null;
    protectUnreadable: boolean;
    order: OrderReading;
    quote: QuoteReading;
    earlier: ToolPaymentState;
    boughtBefore: string | null;
    verdict: BuyVerdict;
    readAgain: boolean;
    buyAgain: string | null;
};
/** What the spend ledger and the chain say of an earlier payment for this request, now. Not read counts as open. */
export declare function readEarlier(input: BuyToolInput, deps: BuyToolDeps, setup: SpendLedgerSetup, signer: SafePaySigner | null): Promise<ToolPaymentState>;
/** One purchase on the ledger. `number` is made from the id of its row, and not a payment hash. */
export type BoughtBefore = {
    number: string;
    byProtect: boolean;
};
/**
 * The newest purchase of this request. The ledger adds each row at the end, so the order of the rows decides and no clock.
 * Undefined when the ledger could not be read.
 */
export declare function readBoughtBefore(input: BuyToolInput, deps: BuyToolDeps, signer: SafePaySigner | null): Promise<BoughtBefore | null | undefined>;
/**
 * Whether another program paid for this request since the call started. {@link readEarlier} says "not_paid" of a payment
 * whose answer was delivered, but one made at the same time is why Protect signed nothing. Not read counts as yes.
 * With `notByProtect` the rows of Protect are left out: it can close an earlier order of its own during the call.
 */
export declare function paidMeanwhile(input: BuyToolInput, deps: BuyToolDeps, signer: SafePaySigner | null, callStart: SpendLedgerCallStart | undefined, notByProtect?: boolean): Promise<boolean>;
export declare function readBuySnapshot(input: BuyToolInput, deps: BuyToolDeps, setup: SpendLedgerSetup, signer: SafePaySigner | null, child: ProtectChild | null, neverFacts: ProtectNeverUsedFacts, readAgain: boolean, maxUsd: number): Promise<BuySnapshot>;
export declare function snapshotToFacts(input: BuyToolInput, deps: BuyToolDeps, snap: BuySnapshot, callStart: SpendLedgerCallStart | undefined): BuyFacts;
