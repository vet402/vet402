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
 * - With a spend ledger: a row whose result is unclear holds the request in every process that shares the ledger.
 * - Solana payments are remembered in memory and on the spend ledger, not in the journal.
 *
 * A payment counts as answered only when the whole body arrived (`paid-answer.ts`). After an answer that was cut,
 * late, too large or empty the request stays held, and `allowRepeatPayment` is the way to buy it again.
 *
 * "The same request" is the wallet, chain, method, URL and body, or `idempotencyKey` when the caller gives one.
 * No signing happens here.
 */
import { CHAIN_PROFILES, type ChainProfile } from "./chain-profile.js";
import { type SafePayJournal, type SafePayJournalRecord } from "./safe-pay-journal.js";
import { type SellerRequest, type SellerRequestBody } from "./seller-request.js";
import { SpendLedgerRefusal, type ReservePaymentRuleContext, type SpendLedger, type SpendLedgerRow } from "./spend-ledger.js";
export { SpendLedgerRefusal };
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
    resource: string;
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
/** Facts written to the spend ledger at signing time (no rail-specific authorization yet). */
export type SpendLedgerGuardFacts = {
    nowMs: number;
    amountMicros: string;
    network: string;
    testnet: boolean;
    payer: string;
    payTo: string;
    asset: string;
    host: string;
    resourceId: string;
    requestKey: string;
    named: boolean;
    jobKeys: string[];
    tool: string | null;
    intent: ReservePaymentRuleContext;
    findBuy?: {
        jobKey: string;
        quoteIssuedAtMs?: number;
    };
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
/**
 * Reads the chain for a signed Solana transaction that was written down, for example in a receipt. Unverified when the
 * record does not say when the transaction stops being valid and the chain does not hold it.
 */
export declare function checkSvmTransaction(args: {
    memo: string;
    transactionB64: string;
    lastValidBlockHeight: number | null;
    signedSlot: number | null;
    payer: string;
    rpcUrl: string;
    /** The record's own time. An earlier one only makes the check read further back. */
    signedAtMs: number;
    fetch: typeof fetch;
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
    /** The Solana RPC of this call. A Solana row on the ledger is read there and nowhere else. */
    svmRpcUrl?: string | null;
    fetch: typeof fetch;
    journal: SafePayJournal | null;
    /** The journal a caller above this one keeps for the same key, when it writes the record itself (safePay). */
    scope: object | null;
    /** The caller named the job, so a payment that was made and answered still counts. */
    named: boolean;
    allowRepeatPayment: boolean;
    /** When true, `complete` keeps the request held until {@link acknowledgePayment} clears `answerPending`. */
    holdUntilAcknowledged?: boolean;
    spendLedger: SpendLedger | null;
    ledgerFacts: SpendLedgerGuardFacts | null;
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
    /** Reserves on the spend ledger, then records Solana facts. Called immediately before the wallet signs. */
    signingSvm(info: Omit<SvmLive, "signedAtMs">): Promise<void>;
    signedSvm(info: Omit<SvmLive, "signedAtMs">): void;
    /** Nothing was signed: take back the claim and the record, and leave what was known before this call. */
    release(): Promise<void>;
    /** Solana: signed but the bytes sent to the seller did not match. Does not block the next call. */
    releaseUnsent(): Promise<void>;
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
    /** Spend-ledger finish failures and notices (append-only for this claim). */
    ledgerNotices(): readonly string[];
};
/** EVM facts from a spend-ledger row, for `previousPayment` and chain checks. No signature fields. */
export declare function journalRecordFromSpendLedgerRow(row: SpendLedgerRow, profile: ChainProfile): SafePayJournalRecord | null;
/**
 * Reads the chain once for a ledger row whose result is unclear, and writes what it shows to that row. For a caller that
 * stops at the ledger before a payment starts. True when the row was corrected. Signs nothing.
 */
export declare function reconcileSpendLedgerRow(args: {
    ledger: SpendLedger;
    row: SpendLedgerRow;
    profile: ChainProfile;
    rpcUrl: string | null;
    fetch: typeof fetch;
}): Promise<boolean>;
/** Checks the earlier payment and takes the request in one step, so two calls cannot both sign. */
export declare function claimPayment(ctx: GuardContext): Promise<{
    earlier: EarlierPayment;
    claim: PaymentClaim | null;
}>;
/** What is known about earlier payments, for a call that signed nothing. */
export type EarlierPaymentReport = {
    paymentState: PaymentState;
    /** The record of the earlier payment. Null when there is none, and for a Solana payment. */
    previousPayment: SafePayJournalRecord | null;
    /** True when the record of earlier payments could not be read, so it is not known whether there is one. */
    unreadable: boolean;
};
/**
 * {@link reportOf} for the functions of this package. A result that carries a signature of this call is left alone.
 * The wallet's address is read only when there is something to look up. `unreadable` adds the reason to the result.
 */
export declare function reportEarlierPayment<T extends {
    signed: boolean;
    paymentState?: PaymentState;
    previousPayment?: SafePayJournalRecord | null;
}>(result: T, journal: SafePayJournal | null, context: () => Promise<GuardContext>, unreadable: (result: T) => T): Promise<T>;
export type EarlierPaymentQuery = {
    /** The request, as it was or would be given to the paying function. A function matches URLs instead, whatever the method, body and wallet. */
    url: string | ((url: string) => boolean);
    method?: string;
    body?: SellerRequestBody | null;
    /** The paying wallet's address. Null when it is not known: every payment for `url` is then looked at. */
    payer: string | null;
    /** Default: every chain this package pays on. */
    network?: ChainProfile["name"];
    idempotencyKey?: string;
    paymentJournal?: SafePayJournal;
    /** Where the caller keeps its own record for the same key, when it is not `paymentJournal`. */
    journalScope?: object;
    rpcUrl?: string | null;
    fetch?: typeof fetch;
};
/**
 * For a tool that stops a request before it calls a paying function: what happened to earlier payments for it.
 * Say what this returns instead of "not paid". Never throws, never signs.
 */
export declare function findEarlierPayment(query: EarlierPaymentQuery): Promise<EarlierPaymentReport>;
/** Clears in-process memory for a payment whose answer was acknowledged (by authorization nonce, or by memo on Solana). */
export declare function acknowledgeLiveByNonce(nonce: string): boolean;
/** For tests: forget every payment this process remembers. */
export declare function resetPaymentGuardForTests(): void;
