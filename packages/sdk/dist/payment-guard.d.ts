/**
 * One request, one live payment (0.13.0).
 *
 * A signed payment can settle after the call that signed it has given up: the connection was cut, the seller
 * answered 500 after settling, or the answer carried no receipt. Signing again for the same request would pay
 * twice. So every signature is remembered against its request, and the next call for that request signs only
 * when the earlier payment is known to be unable to settle.
 *
 * What it covers:
 * - Always: calls in this process, for 24 hours, through a record in memory.
 * - With `paymentJournal` (for example {@link createFilePaymentJournal}): calls in other processes too, because the record is written before the wallet signs.
 *   Two processes that start at the same moment can both read an empty journal, so the journal needs one writer
 *   at a time per job.
 * - Solana payments are remembered in memory only.
 *
 * A payment counts as answered only when the whole body arrived (`paid-answer.ts`). After an answer that was cut,
 * late, too large or empty the request stays held, and `allowRepeatPayment` is the way to buy it again.
 *
 * "The same request" is the wallet, chain, method, URL and body, or `idempotencyKey` when the caller gives one.
 * No signing happens here.
 */
import { CHAIN_PROFILES, type ChainProfile } from "./chain-profile.js";
import { type SafePayJournal, type SafePayJournalRecord } from "./safe-pay-journal.js";
import { type SellerRequest } from "./seller-request.js";
/**
 * "paid": the money moved. "may_have_paid": a signed payment exists and may have settled or may still settle.
 * "not_paid": nothing was signed, or what was signed can no longer settle and did not.
 */
export type PaymentState = "paid" | "may_have_paid" | "not_paid";
/** Public JSON-RPC endpoints of the chain operator, read only after a payment whose result is unclear. */
export declare const DEFAULT_PAYMENT_RPC_URLS: Record<keyof typeof CHAIN_PROFILES, string>;
/** How long the chain is read after a lost answer. A settlement made while the answer was in flight shows up within a few blocks. */
export declare const DEFAULT_CHAIN_CHECK_MS = 4000;
type SvmLive = {
    memo: string;
    /** The exact message that was signed, base64. A transaction on chain is this payment only when its message is the same bytes. */
    messageB64: string;
    /** The last block height the blockhash is good for, and the slot it was read at. Null when the RPC left them out. */
    lastValidBlockHeight: number | null;
    signedSlot: number | null;
    payer: string;
    rpcUrl: string;
    signedAtMs: number;
};
export type PaymentCheck = {
    kind: "used";
    txHash: string | null;
} | {
    kind: "expired_unused";
} | {
    kind: "unexpired_unused";
} | {
    kind: "unverified";
    reason: string;
};
export declare function paymentRequestKey(input: {
    idempotencyKey?: string;
    network: string;
    payer: string;
    resource: string;
    request: SellerRequest;
}): Promise<string>;
/** Reads whether one EIP-3009 authorization was used. Sends nothing but reads. */
export declare function checkEvmPayment(args: {
    record: SafePayJournalRecord;
    profile: ChainProfile;
    rpcUrl: string | null;
    fetch: typeof fetch;
    /** Keep reading this long while the authorization is unused. Set when the answer was lost, so the settlement may be only seconds old. */
    waitMs?: number;
}): Promise<PaymentCheck>;
export type EarlierPayment = {
    ok: true;
    clearedExpired: boolean;
} | {
    ok: false;
    reason: "previous_payment_pending" | "previous_payment_settled";
    /** "in_progress", or the word of the chain read. */
    detail: string;
    record: SafePayJournalRecord | null;
};
export type GuardContext = {
    key: string;
    profile: ChainProfile;
    rpcUrl: string | null;
    fetch: typeof fetch;
    journal: SafePayJournal | null;
    /** The journal a caller above this one keeps for the same key, when it writes the record itself (safePay). */
    scope: object | null;
    /** The caller named the job, so a payment that was made and answered still counts. */
    named: boolean;
    allowRepeatPayment: boolean;
};
/** The wallet was asked and did not sign, so no payment exists behind this record. */
export declare function isUnsigned(stored: unknown): boolean;
export declare function linkRequest(ctx: Pick<GuardContext, "key" | "journal" | "scope">, paidKey: string): void;
/** Drops what this process remembers, once the caller's own journal has settled the question. An in-flight payment stays. */
export declare function forgetPayment(ctx: Pick<GuardContext, "key" | "journal" | "scope">): void;
/** Looks at one earlier payment. Never signs, never reserves. */
export declare function readEarlierPayment(ctx: GuardContext): Promise<EarlierPayment>;
export type PaymentClaim = {
    /** Writes the record. Called before the wallet signs. Throws when the journal cannot be written. */
    signingEvm(record: Omit<SafePayJournalRecord, "idempotencyKey" | "recordedAt" | "state" | "txHash" | "delivered">): Promise<void>;
    signedSvm(info: Omit<SvmLive, "signedAtMs">): void;
    /** Nothing was signed: take back the claim and the record, and leave what was known before this call. */
    release(): Promise<void>;
    /** The seller answered and the money moved, so a later call is a new purchase. */
    complete(txHash: string | null): Promise<void>;
    /** The payment may still settle, or settled without an answer. Later calls for this request are held. */
    hold(outcome: {
        settled: boolean;
        txHash: string | null;
    }): Promise<void>;
    /** The signed payment can never settle. */
    dead(): Promise<void>;
    record(): SafePayJournalRecord | null;
};
/** Checks the earlier payment and takes the request in one step, so two calls cannot both sign. */
export declare function claimPayment(ctx: GuardContext): Promise<{
    earlier: EarlierPayment;
    claim: PaymentClaim | null;
}>;
/**
 * A call can be refused before it reaches the guard: the seller is down, or the verdict changed. "Not paid" would
 * then hide an earlier payment for the same request, so the earlier one is looked up and reported. The reasons
 * stay as they are. The wallet's address is read only when there is something to look up.
 */
export declare function reportEarlierPayment<T extends {
    status: string;
    paymentState?: PaymentState;
    previousPayment?: SafePayJournalRecord | null;
}>(result: T, journal: SafePayJournal | null, context: () => Promise<GuardContext>): Promise<T>;
/** For tests: forget every payment this process remembers. */
export declare function resetPaymentGuardForTests(): void;
export {};
