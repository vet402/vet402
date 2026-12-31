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
 * - With a spend ledger: a row whose result is unclear holds the request in every process that shares the ledger, and
 *   a call that stops before it signs reads the row to say what happened to the money.
 * - Solana payments are remembered in memory and on the spend ledger, not in the journal.
 *
 * A payment counts as answered only when the whole body arrived (`paid-answer.ts`). After an answer that was cut,
 * late, too large or empty the request stays held, and `allowRepeatPayment` is the way to buy it again.
 *
 * "The same request" is the wallet, chain, method, URL and body, or `idempotencyKey` when the caller gives one.
 *
 * The same request on another chain is the same purchase. So a call also holds and reads the keys that the request has
 * on the other mainnets ({@link siblingRequestKeys}):
 * - the ledger row carries them in `jobKeys`, and the row in memory is kept under all of them,
 * - the record is written under the call's own key, then the other keys are read again, and only then the wallet is asked,
 * - a payment on a chain besides Base is also written under the Base key after the signature and before it is sent,
 * - a payment that was answered leaves a delivery mark, so a call that was already running sees it.
 * No signing happens here.
 */
import { CHAIN_PROFILES, type ChainProfile, type KnownChainName } from "./chain-profile.js";
import { type SafePayJournal, type SafePayJournalRecord } from "./safe-pay-journal.js";
import { type SellerRequest, type SellerRequestBody } from "./seller-request.js";
import { SpendLedgerRefusal, type ReservePaymentRuleContext, type SpendLedger, type SpendLedgerCallStart, type SpendLedgerRow, type SpendLedgerRowState } from "./spend-ledger.js";
export { SpendLedgerRefusal };
/**
 * "paid": the money moved. "may_have_paid": a signed payment exists and may have settled or may still settle.
 * "not_paid": nothing was signed, or what was signed can no longer settle and did not.
 */
export type PaymentState = "paid" | "may_have_paid" | "not_paid";
/** Public JSON-RPC endpoints of the chain operator, read only after a payment whose result is unclear. */
export declare const DEFAULT_PAYMENT_RPC_URLS: Record<keyof typeof CHAIN_PROFILES, string>;
/** A JSON-RPC URL per chain, for the chains a call reads besides its own. A chain that is left out is read at its public RPC. */
export type PaymentRpcUrls = Partial<Record<KnownChainName, string>>;
/** The RPC of the chain a call pays on. `rpcUrl` names it, and `null` reads nothing. */
export declare function callRpcUrl(name: KnownChainName, rpcUrl: string | null | undefined, rpcUrls: PaymentRpcUrls | undefined): string | null;
/** The RPC of a chain the call does not pay on. The `rpcUrl` of the call is for another chain, so it is never read here. */
export declare function otherRpcUrl(name: KnownChainName, rpcUrl: string | null | undefined, rpcUrls: PaymentRpcUrls | undefined): string | null;
export declare function assertRpcUrls(rpcUrls: unknown): void;
/** How long the chain is read after a lost answer. A settlement made while the answer was in flight shows up within a few blocks. */
export declare const DEFAULT_CHAIN_CHECK_MS = 4000;
export type SvmLive = {
    resource: string;
    /** CAIP-2 name of the chain it was signed for. The RPC must be on that chain before "not found" means anything. */
    network: string;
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
/** The payment a wallet was asked to sign. One of the two is set. Nothing here is a signature. */
export type AskedPayment = {
    evm: SafePayJournalRecord;
    svm: null;
} | {
    evm: null;
    svm: SvmLive;
};
type LiveRow = {
    inFlight: boolean;
    atMs: number;
    record: SafePayJournalRecord | null;
    svm: SvmLive | null;
    /** A delivered Solana payment that waits for {@link acknowledgeLiveByNonce}. Solana rows have no journal record to carry this. */
    svmAnswerPending: boolean;
    settled: boolean;
    ledgerRowId: string | null;
    /** The ledger row of this payment as it was last written, so a later chain read can correct it. */
    ledgerRow: {
        ledger: SpendLedger;
        id: string;
        state: SpendLedgerRowState;
        updatedAt: number;
    } | null;
    ledgerNotices: string[];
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
    callStart?: SpendLedgerCallStart;
    repeatOfRowId?: string;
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
export type PaymentRequest = {
    idempotencyKey?: string;
    network: string;
    payer: string;
    resource: string;
    request: SellerRequest;
};
export declare function paymentRequestKey(input: PaymentRequest): Promise<string>;
/** The key of one request on the spend ledger. A name is one job per wallet and chain. */
export declare function spendLedgerRequestKey(key: string, named: boolean, network: string, payer: string): Promise<string>;
/** The keys one request has on another chain. */
export type SiblingRequest = {
    profile: ChainProfile;
    /** In the journal and in memory. A name is the same on every chain. */
    key: string;
    /** On the spend ledger: what goes into `jobKeys`. */
    ledgerKey: string;
    /** Of the delivery mark in the journal. */
    markKey: string;
};
/**
 * The same request on every other mainnet this package knows. Everything that asks "was this already paid" goes through
 * here, so two chains can never disagree about what "the same request" is. A testnet has no siblings, and neither has a
 * Solana wallet, because another address pays there.
 */
export declare function siblingRequestKeys(input: PaymentRequest): Promise<SiblingRequest[]>;
/** What one call holds and has seen of its request on the other chains. A function passes it to the one it calls. */
export type CrossChain = {
    siblings: SiblingRequest[];
    /** Where a delivery of this call is marked, on its own chain. Two when `safePay` pays another URL than it was asked for. */
    ownMarks: string[];
    /** The marks of the other chains, and of its own when the journal has conditional writes, as this call first saw them. */
    marks: ReadonlyMap<string, SafePayJournalRecord | null>;
    /** A mark could not be read, so a delivery during this call could not be seen. */
    unreadable: boolean;
    /** When the outermost call started. A mark written after it is a delivery during this call. */
    startedAtMs: number;
    /** The journal that holds the record of this payment. `safePay` writes a named one itself, and then `GuardContext.journal` is null. */
    keptIn: SafePayJournal | null;
};
/** What an outer call of this package gives the one it calls. It is not an option for callers, so no public type names it. */
export declare function handDown(crossChain: CrossChain | undefined): object;
export declare function handedDown(options: object): CrossChain | undefined;
/** Never throws for a journal that cannot be read. `also` is what a calling function already knows. */
export declare function crossChainOf(request: PaymentRequest, args: {
    journal: SafePayJournal | null;
    startedAtMs: number;
    keptIn?: SafePayJournal | null;
    also?: CrossChain;
}): Promise<CrossChain>;
export type SettlementSeen = {
    kind: "used";
    txHash: `0x${string}`;
} | {
    kind: "unused";
} | {
    kind: "unavailable";
    reason: "logs_rejected" | "logs_timeout" | "logs_failed";
};
export declare function findSettlementTx(client: {
    getBlockNumber(): Promise<bigint>;
    getLogs(q: {
        fromBlock: bigint;
        toBlock: bigint;
        address: string;
        topics: string[];
    }): Promise<{
        transactionHash: `0x${string}`;
        topics?: unknown[];
    }[]>;
}, profile: {
    blockSeconds: number;
    logBlocks: number;
}, filter: {
    address: string;
    topics: string[];
    nonceMatches(log: {
        transactionHash: `0x${string}`;
        topics?: unknown[];
    }): boolean;
}, nowSec: number, earliestSec: number | null, clock?: {
    nowMs?: () => number;
    budgetMs?: number;
}): Promise<SettlementSeen>;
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
 * Reads whether a signed Solana transaction landed.
 *
 * Anyone can put a transaction that names the payer and copies the memo on chain, because the seller has seen the
 * memo. So two things decide, and neither can be made by someone else:
 * - Paid: a successful transaction whose message is byte for byte the one that was signed.
 * - Not paid: the finalized chain is past the last block the blockhash was good for, and the payer's history, read
 *   from a node at least that far along, holds no such transaction. The history must reach back past the signature:
 *   nodes drop old records, and one that dropped them answers with an empty list. So the same answer must show an
 *   older transaction of the payer, because a second request can be served by another node. A long history is read in
 *   pages, each one starting where the page before it ended. After it, the RPC must name the chain of the payment and
 *   still hold the block it was signed at.
 * A failed transaction says nothing. Anything unreadable, and a lookup that takes longer than `totalMs`, is
 * unverified, which holds the next payment.
 */
export declare function checkSvmPayment(row: SvmLive, fetchFn: typeof fetch, totalMs?: number): Promise<PaymentCheck>;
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
    /** Default: Solana mainnet. */
    network?: string;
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
    /** Set when the spend ledger told: what a paying function adds to its reason codes. */
    ledgerCodes?: string[];
};
/**
 * An earlier payment that went through is open in one of two ways. The seller gave no complete answer: no extra code.
 * The seller answered and the answer did not reach the caller: this code, on every path that stops for that payment.
 */
export declare const ANSWER_NOT_DELIVERED = "answer_not_delivered";
export declare function answerNotDeliveredCodes(record: {
    answerPending?: boolean;
} | null | undefined): (typeof ANSWER_NOT_DELIVERED)[];
export declare function settledDetail(record: {
    answerPending?: boolean;
} | null): string;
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
    /** Read the balance of the wallet right before it is asked to sign, and refuse a payment that it cannot cover. */
    checkBalance?: boolean;
    /** The RPCs of the other chains. */
    rpcUrls?: PaymentRpcUrls;
    /** Left out: the request is looked at on the chain of the call only. A payment besides Base needs it. */
    crossChain?: CrossChain;
};
/** The context of a call that stopped early, with what its key on the spend ledger is made of. */
export type EarlyStopContext = GuardContext & {
    network: string;
    payer: string;
};
/** The wallet was asked and did not sign, so no payment exists behind this record. */
export declare function isUnsigned(stored: unknown): boolean;
/** Another payment for the same request was found after the ledger let this one in. The wallet was not asked. */
export declare class EarlierPaymentRefusal extends SpendLedgerRefusal {
    readonly record: SafePayJournalRecord | null;
    constructor(record: SafePayJournalRecord | null);
}
/**
 * For a named job, whose key is the same on every chain: right before its record is written. Throws for a payment on
 * another chain that this call has not looked at.
 */
export declare function assertNamedKeyFree(stored: unknown, profile: ChainProfile, allowRepeatPayment: boolean, known: (nonce: string) => boolean): void;
/** For a named job, right after its record was written: false when a payment on another chain wrote over it. */
export declare function namedKeyIsMine(stored: unknown, record: SafePayJournalRecord, profile: ChainProfile): boolean;
export declare function linkRequest(ctx: Pick<GuardContext, "key" | "journal" | "scope">, paidKey: string): void;
/** Drops what this process remembers, once the caller's own journal has settled the question. An in-flight payment stays. */
export declare function forgetPayment(ctx: Pick<GuardContext, "key" | "journal" | "scope">): void;
/** The chain an earlier record is read on: the chain of the record. */
export declare function railOf(ctx: Pick<GuardContext, "profile" | "rpcUrl" | "rpcUrls">, network: string): {
    profile: ChainProfile;
    rpcUrl: string | null;
};
/** What one look at the earlier payments has settled so far. */
type Looked = {
    rows: Set<LiveRow>;
    nonces: Set<string>;
};
/**
 * Looks at one earlier payment. Never signs, never reserves. With `peek` a payment that the caller chose to repeat stays
 * remembered: a call that is refused later must leave it as it was.
 */
export declare function readEarlierPayment(ctx: GuardContext, peek?: boolean, looked?: Looked): Promise<EarlierPayment>;
export type PaymentClaim = {
    /** Writes the record. Called before the wallet signs. Throws when the journal cannot be written. */
    signingEvm(record: Omit<SafePayJournalRecord, "idempotencyKey" | "recordedAt" | "state" | "txHash" | "delivered">): Promise<void>;
    /** Reserves on the spend ledger, then records Solana facts. Called immediately before the wallet signs. */
    signingSvm(info: Omit<SvmLive, "signedAtMs">, pays: {
        tokenAccount: string;
        asset: string;
        amount: string;
    }): Promise<void>;
    signedSvm(info: Omit<SvmLive, "signedAtMs">): void;
    /** Besides Base: writes the record under the Base key too. Called after the signature and before it is sent. Never throws. */
    signedEvm(): Promise<void>;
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
    rpcUrls?: PaymentRpcUrls;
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
    /** Which record could not be read. */
    unreadableReason?: UnreadableRecord;
    /** The reason codes of the paying functions for it. Set when the spend ledger is what told. */
    reasonCodes?: string[];
};
type UnreadableRecord = "journal_unreadable" | "spend_ledger_unreadable";
/** What the spend ledger knows about a job that is not one request, for example a find-and-buy job. Never throws. */
export declare function reportLedgerJob(args: {
    ledger: SpendLedger;
    jobKeys: readonly string[];
    rpcUrl: string | null | undefined;
    rpcUrls?: PaymentRpcUrls;
    fetch: typeof fetch;
}): Promise<EarlierPaymentReport>;
/**
 * {@link reportOf} for the functions of this package. A result that carries a signature of this call is left alone.
 * The wallet's address is read only when there is something to look up. `explain` adds reasons to the result.
 * `jobKeys` are the other keys the payment would have had on the spend ledger.
 */
export declare function reportEarlierPayment<T extends {
    signed: boolean;
    paymentState?: PaymentState;
    previousPayment?: SafePayJournalRecord | null;
}>(result: T, kept: {
    journal: SafePayJournal | null;
    spendLedger: SpendLedger | null;
    jobKeys: readonly string[];
}, context: () => Promise<EarlyStopContext>, explain: (result: T, reasons: string[]) => T): Promise<T>;
export type EarlierPaymentQuery = {
    /** The request, as it was or would be given to the paying function. A function matches URLs instead, whatever the method, body and wallet. */
    url: string | ((url: string) => boolean);
    method?: string;
    body?: SellerRequestBody | null;
    /** The paying wallet's address. Null when it is not known: every payment for `url` is then looked at. */
    payer: string | null;
    /** Default: every chain this package knows. A payment for the same request on another mainnet is reported too. */
    network?: ChainProfile["name"];
    idempotencyKey?: string;
    paymentJournal?: SafePayJournal;
    /** Where the caller keeps its own record for the same key, when it is not `paymentJournal`. */
    journalScope?: object;
    /**
     * The spend ledger of the paying function. It names a request by a hash of its method, URL and body, so a `url` that
     * is a function cannot be compared with it: open payments there are then reported as `spend_ledger_unreadable`. With
     * `payer: null` a string `url` is looked up for every wallet on the ledger.
     */
    spendLedger?: SpendLedger;
    /** Other keys of the payment on the spend ledger, for example from `findBuyJobKeySha256`. */
    jobKeys?: readonly string[];
    /** The RPC of `network` (default Base). `null` reads no chain. */
    rpcUrl?: string | null;
    /** The RPCs of the other chains. Default: their public RPC. */
    rpcUrls?: PaymentRpcUrls;
    /** The Solana RPC. A Solana payment on the spend ledger is read there and nowhere else. */
    svmRpcUrl?: string | null;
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
