/**
 * The payment journal for safePay retries across calls (0.10.11).
 *
 * A caller that retries a job (after a crash, a restart, or a timeout) can pay the same seller twice: the
 * first EIP-3009 authorization may still settle while the retry signs a second one. The journal keeps the
 * signed authorization's nonce per caller job (`idempotencyKey`), written before the wallet signs. A retry with
 * the same key reads the chain first. When the nonce was used, nothing new is signed.
 *
 * Chain reads use the caller's JSON-RPC URL. Nothing here holds keys or sends money.
 */
import { type KnownChainName } from "./chain-profile.js";
/** keccak256("AuthorizationUsed(address,bytes32)"), the EIP-3009 event topic. */
export declare const AUTHORIZATION_USED_TOPIC = "0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5";
/** First 4 bytes of keccak256("authorizationState(address,bytes32)"). */
export declare const AUTHORIZATION_STATE_SELECTOR = "0xe94a0102";
/** One signed (or about to be signed) EIP-3009 authorization, kept per caller job. */
export type SafePayJournalRecord = {
    idempotencyKey: string;
    /** The URL the authorization was signed for. */
    resource: string;
    /** CAIP-2 network, for example "eip155:8453". */
    network: string;
    chainId: number;
    payer: string;
    payTo: string;
    /** The token contract (the EIP-712 verifyingContract). */
    asset: string;
    /** Smallest units, as signed. */
    amount: string;
    nonce: string;
    validAfter: string;
    /** Unix seconds. After a block at or past this time, the authorization can no longer settle. */
    validBefore: string;
    /** ISO time the record was written, before the wallet signed. */
    recordedAt: string;
    /**
     * "signing" is written before the wallet signs. "paid" and "failed" follow the seller's answer. "unsigned" replaces
     * "signing" when the wallet did not sign (0.13.0): no payment exists, and the next call may pay.
     */
    state: "signing" | "paid" | "failed" | "unsigned";
    /** The seller's settlement transaction, when it named one. */
    txHash: string | null;
    /** True once the seller's answer came back for this payment. Absent on records written before 0.13.0. */
    delivered?: boolean;
    /**
     * True while money moved and the answer arrived but the caller has not acknowledged delivery
     * (MCP: stdio response not fully written). Absent means the same as false.
     */
    answerPending?: boolean;
    /** Local path where the answer body was saved when the MCP caller cancelled before stdio finished (optional). */
    answerSavedPath?: string;
};
/**
 * Where the records live. The caller supplies it (a file, a database row, Redis ...). `get` returns null or
 * undefined when the key has no record. A `put` that throws before signing stops the payment.
 */
export type SafePayJournal = {
    get(key: string): Promise<SafePayJournalRecord | null | undefined> | SafePayJournalRecord | null | undefined;
    put(key: string, record: SafePayJournalRecord): Promise<void> | void;
    /** Every record it holds (0.13.0, optional). Used to answer for a URL when the paying wallet is not known. */
    list?(): Promise<SafePayJournalRecord[]> | SafePayJournalRecord[];
    /** True when the records outlive this process (0.17.0, optional). A journal that does not say counts as one that does not. */
    durable?(): Promise<boolean> | boolean;
    /**
     * Writes `record` only when the key has no record, or has the one with the nonce `after`. True when it was written
     * (0.17.0, optional, together with `swap`). No other call may write the key between the comparison and the write.
     */
    create?(key: string, record: SafePayJournalRecord, after: string | null): Promise<boolean> | boolean;
    /**
     * Does what `put` does, but only while the key has the record with this nonce. True when it did (0.17.0, optional,
     * together with `create`). No other call may write the key between the comparison and the write.
     */
    swap?(key: string, record: SafePayJournalRecord, nonce: string): Promise<boolean> | boolean;
};
/** The two conditional writes of a journal, or null when it does not have both. */
export declare function conditionalWrites(journal: SafePayJournal | null): Required<Pick<SafePayJournal, "create" | "swap">> | null;
/** Changes the record of one payment. False when the record under the key is no longer that payment. */
export declare function putOwn(journal: SafePayJournal, key: string, record: SafePayJournalRecord): Promise<boolean>;
/** Start of the key made from a request the caller did not name. */
export declare const REQUEST_KEY_PREFIX = "vet402:request:";
/**
 * Start of the key of a delivery mark: the last payment of a request that was answered on one chain. A call for the same
 * request on another chain compares it. It does not start like a request key, so the file
 * journal keeps it. It is a note next to the payments, not one of them, so `list()` leaves it out.
 */
export declare const DELIVERED_KEY_PREFIX = "done:";
/** How long a request the caller did not name is held. Every authorization has expired long before. */
export declare const HOLD_UNNAMED_MS: number;
/** A journal kept in this process's memory. It does not survive a restart, so pass your own for that. */
export declare function createMemoryPaymentJournal(): SafePayJournal;
/** The journal safePay uses when `idempotencyKey` is set and no `paymentJournal` is passed. */
export declare const defaultPaymentJournal: SafePayJournal;
type RpcCaller = (method: string, params: unknown[]) => Promise<unknown>;
export declare function rpcCaller(fetchFn: typeof fetch, rpcUrl: string, timeoutMs: number): RpcCaller;
export type TxReceipt = {
    status?: unknown;
    blockNumber?: unknown;
    logs?: unknown;
};
/** True when the receipt carries AuthorizationUsed(payer, nonce) from the token contract. */
export declare function receiptUsesAuthorization(receipt: TxReceipt, asset: string, payer: string, nonce: string): boolean;
export type JournalCheck = {
    kind: "used";
    txHash: string | null;
} | {
    kind: "expired_unused";
} | {
    kind: "unexpired_unused";
} | {
    kind: "unverified";
    reason: "journal_record_invalid" | "journal_network_differs" | "journal_no_rpc" | "journal_rpc_unreadable";
};
export declare function recordIsWellFormed(r: unknown): r is SafePayJournalRecord;
/**
 * Decides what an earlier record means for a retry. The nonce is read at the very block whose time was read, so
 * "unused" plus "a block at or past validBefore" means it can never settle. A node that is behind that block answers
 * with an error, never with an older "unused". Only the payer's own signature can change the nonce.
 */
export declare function checkJournalRecord(record: unknown, ctx: {
    network: KnownChainName;
    rpc: RpcCaller | null;
}): Promise<JournalCheck>;
export type SafePayConfirmation = {
    /** Blocks asked for (`confirmations`). */
    required: number;
    /** True when the settlement transaction succeeded, moved this authorization, and has `required` blocks. */
    confirmed: boolean;
    txHash: string;
    /** The block that included the transaction. Null until a receipt was read. */
    blockNumber: number | null;
    /** Blocks counted so far, the including block as 1. */
    confirmations: number;
    /** "ok", "timeout", "reverted", "not_this_payment", "authorization_unknown" or "rpc_unreadable". */
    reason: "ok" | "timeout" | "reverted" | "not_this_payment" | "authorization_unknown" | "rpc_unreadable";
};
/**
 * Waits until the settlement transaction has `required` blocks, or `timeoutMs` passes. The receipt must show
 * success and AuthorizationUsed for this payer and nonce, so a seller cannot name someone else's transaction.
 */
export declare function waitForConfirmations(args: {
    rpc: RpcCaller;
    txHash: string;
    required: number;
    timeoutMs: number;
    authorization: {
        asset: string;
        payer: string;
        nonce: string;
    } | null;
}): Promise<SafePayConfirmation>;
export {};
