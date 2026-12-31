import { type BalanceShortfall, type PayerBalance } from "./wallet-balance.js";
import { SOLANA_DEVNET_NETWORK } from "./solana-network-ids.js";
import { type SpendIntent, type SpendRecord, type SpendRuleRefusal, type SpendRules } from "./spend-rules.js";
export declare const LEDGER_VERSION: 1;
export declare const DAY_MS: number;
export declare const HOUR_MS: number;
export declare const PRUNE_AFTER_MS: number;
/** Hold row lifetime while an approval link may be in flight (15 min approval + 10 min signing). */
export declare const APPROVAL_HOLD_TTL_MS: number;
export declare const SPEND_LEDGER_FAILURES: readonly ["spend_ledger_unreadable", "spend_ledger_unwritable", "spend_ledger_busy", "spend_rules_unreadable", "spend_rules_invalid", "spend_rules_missing", "spend_rule_refused", "previous_payment_pending", "previous_payment_settled", "approval_pending", "payer_insufficient_balance"];
export type SpendLedgerFailureCode = (typeof SPEND_LEDGER_FAILURES)[number];
export type SpendLedgerRowState = "reserved" | "settled" | "unknown" | "released";
export type SpendLedgerEvmFacts = {
    nonce: string;
    validAfter: string;
    validBefore: string;
};
export type SpendLedgerSvmFacts = {
    memo: string;
    messageB64: string;
    lastValidBlockHeight: number | null;
    signedSlot: number | null;
};
export type SpendLedgerRow = {
    id: string;
    state: SpendLedgerRowState;
    kind: "payment" | "approval_hold";
    at: number;
    updatedAt: number;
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
    evm: SpendLedgerEvmFacts | null;
    svm: SpendLedgerSvmFacts | null;
    txHash: string | null;
    delivered: boolean | null;
    /** True while the answer is not acknowledged by the caller (optional, forward-compatible). */
    answerPending?: boolean;
    /** Path on disk when the answer was saved but not delivered to the caller (optional). */
    answerSavedPath?: string;
    tool: string | null;
    sent?: boolean;
    approvalUrl?: string;
    approvalExpiresAt?: string;
};
export type SpendLedgerFile = {
    version: typeof LEDGER_VERSION;
    rulesSeen: boolean;
    rows: SpendLedgerRow[];
};
/** Every field a ledger row may hold. {@link validateSpendLedgerRow} reads back each of them. */
export declare const SPEND_LEDGER_ROW_FIELDS: readonly ["id", "state", "kind", "amountMicros", "network", "payer", "payTo", "asset", "host", "resourceId", "requestKey", "tool", "txHash", "at", "updatedAt", "testnet", "named", "jobKeys", "evm", "svm", "delivered", "answerPending", "answerSavedPath", "sent", "approvalUrl", "approvalExpiresAt"];
export declare class SpendLedgerRefusal extends Error {
    readonly code: SpendLedgerFailureCode;
    readonly spendRule?: SpendRuleRefusal;
    /** When {@link SpendLedgerRefusal.code} is spend_ledger_busy, paths the operator may remove after stopping MCP. */
    readonly busyFiles?: string[];
    /** Set when {@link SpendLedgerRefusal.code} is `previous_payment_pending`. */
    readonly pendingRow?: SpendLedgerRow;
    /**
     * When {@link SpendLedgerRefusal.code} is a ledger I/O failure, true if enforced spend-rules apply
     * (rules file configured or `rulesEnforced`). Undefined means treat as strict.
     */
    readonly rulesActive?: boolean;
    /** When {@link SpendLedgerRefusal.code} is `spend_rule_refused` and {@link spendRule} is `max_per_tx`. */
    readonly spendRuleCapUsd?: number;
    /** Set when {@link SpendLedgerRefusal.code} is `payer_insufficient_balance`. */
    readonly shortfall?: BalanceShortfall;
    constructor(code: SpendLedgerFailureCode, opts?: {
        spendRule?: SpendRuleRefusal;
        spendRuleCapUsd?: number;
        busyFiles?: string[];
        pendingRow?: SpendLedgerRow;
        rulesActive?: boolean;
        shortfall?: BalanceShortfall;
    });
}
/**
 * One ledger row with every known field checked. A field this version does not know is left out. A field that would
 * hold a secret, or a known field with a wrong value, makes the row unreadable.
 */
export declare function validateSpendLedgerRow(raw: unknown): SpendLedgerRow | null;
export declare function parseSpendLedgerFile(parsed: unknown): SpendLedgerFile | null;
export declare function emptySpendLedgerFile(): SpendLedgerFile;
/** Broken ledger bytes: rules were applied before if this pattern appears (whitespace-tolerant). */
export declare function ledgerRawTextImpliesRulesSeen(text: string): boolean;
export declare function spendRulesAreActive(rulesEnforced: boolean, rulesFilePresent: boolean): boolean;
/**
 * When spend rules are not active, whether infra failure (e.g. unreadable ledger) must block signing.
 */
export declare function ledgerInfraShouldBlockWhenRulesOptional(rulesEnforced: boolean, rulesFilePresent: boolean, unreadableLedgerRawText: string | undefined): boolean;
export type LedgerPeekWhenRulesOptional = "rules_missing" | "unreadable_refuse" | "allow" | "allow_with_notice";
/** Gate for {@link VET402_SPEND_DIR}=off peek when no spend-rules file is in effect. */
export declare function classifyLedgerPeekWhenRulesOptional(rawText: string): LedgerPeekWhenRulesOptional;
export { SOLANA_DEVNET_NETWORK };
export declare function isMaxPerDaySpendRule(rule: SpendRuleRefusal | undefined): boolean;
/** Up to `limit` pending rows due for §5 cap refresh (EVM `validBefore` passed, or SVM with `lastValidBlockHeight`). */
export declare function pickExpiredPendingForReconcile(rows: SpendLedgerRow[], nowMs: number, limit: number): SpendLedgerRow[];
export declare function ledgerTestnetForNetwork(network: string): boolean;
/** Micro-dollars to USD for {@link evaluateSpendRules}; never rounds below the true micro amount. */
export declare function microsToUsd(micros: bigint): number;
/** Rows that should feed spend-rule windows. Future-dated rows still count when the clock moves back. */
export declare function ledgerRowsToSpendRecords(rows: SpendLedgerRow[], nowMs: number): SpendRecord[];
export declare function pruneSpendLedgerRows(rows: SpendLedgerRow[], nowMs: number): SpendLedgerRow[];
/** When an approval hold ends. Unreadable expiry leans toward staying held. The hold is never longer than 25 minutes from `at`. */
export declare function approvalHoldExpiresAtMs(row: SpendLedgerRow): number;
export declare function isApprovalHoldExpired(row: SpendLedgerRow, nowMs: number): boolean;
export declare function isApprovalHoldActive(row: SpendLedgerRow, nowMs: number): boolean;
export declare function isSpendRowPending(row: SpendLedgerRow, nowMs: number): boolean;
/** The rows of {@link SpendLedger.listOpenPayments}. */
export declare function openPaymentsOnLedger(rows: readonly SpendLedgerRow[], nowMs: number): SpendLedgerRow[];
export declare function pendingCollisionRefusalCode(collision: SpendLedgerRow, allowRepeatPayment: boolean): "previous_payment_pending" | "previous_payment_settled";
/**
 * Blocks repeat find-and-buy for the same job within the rolling day.
 * Pending and outcome-unknown rows always block (quotes do not override).
 * Settled rows block unless a fresh quote was issued after every settled row's updatedAt.
 */
export declare function findFindBuyJobBlock(rows: SpendLedgerRow[], jobKey: string, nowMs: number, quoteIssuedAtMs?: number): SpendLedgerRow | null;
/** @deprecated Use {@link findFindBuyJobBlock}. Kept for older mutation id "delivered-job-block". */
export declare function findDeliveredJobKeyBlock(rows: SpendLedgerRow[], jobKey: string, nowMs: number): SpendLedgerRow | null;
/**
 * What the ledger held when a paying call started. A payment that was finished by then does not hold the call. One that
 * finishes later ran at the same time, so it counts as this purchase.
 */
export type SpendLedgerCallStart = {
    atMs: number;
    /** Ids of the payments that were finished. Null when the ledger could not say, and then `atMs` is compared. */
    finishedIds: readonly string[] | null;
    /** Ids of the payments that still held their request after their own call had ended. Only a repeat purchase looks at them. */
    heldIds?: readonly string[];
};
/** The rows of {@link SpendLedger.listFinishedPayments}: settled, and not holding their request any more. */
export declare function finishedPaymentsOnLedger(rows: readonly SpendLedgerRow[], nowMs: number): string[];
/**
 * Payments that still hold their request although the call that made them is over: settled without an answer, settled with an
 * answer nobody acknowledged, or unknown. A reserved row is left out, because its call can still be running.
 */
export declare function heldPaymentsOnLedger(rows: readonly SpendLedgerRow[], nowMs: number): string[];
/** Take this first in a paying call, before anything that waits. Never throws. */
export declare function spendLedgerCallStart(ledger: SpendLedger): Promise<SpendLedgerCallStart>;
export declare function findPendingCollision(rows: SpendLedgerRow[], requestKey: string, jobKeys: string[], nowMs: number, allowRepeatPayment?: boolean, findBuy?: {
    jobKey: string;
    quoteIssuedAtMs?: number;
}, callStart?: SpendLedgerCallStart, repeatOfRowId?: string): SpendLedgerRow | null;
/** Caller context for spend rules. Amount for caps is always taken from {@link ReservePaymentInput.amountMicros}. */
export type ReservePaymentRuleContext = Omit<SpendIntent, "amountUsd">;
export type ReservePaymentInput = {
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
    evm: SpendLedgerEvmFacts | null;
    svm: SpendLedgerSvmFacts | null;
    tool: string | null;
    intent: ReservePaymentRuleContext;
    rules: SpendRules | null;
    rulesEnforced: boolean;
    allowRepeatPayment?: boolean;
    findBuy?: {
        jobKey: string;
        quoteIssuedAtMs?: number;
    };
    /** From {@link spendLedgerCallStart}. Without it, a payment that finished during the call does not hold it. */
    callStart?: SpendLedgerCallStart;
    /** With {@link allowRepeatPayment}, the settled row id this purchase replaces. Other rows still hold. */
    repeatOfRowId?: string;
    /** What the wallet holds, when the caller read it. A ledger that does not know this field reserves as before. */
    payerBalance?: PayerBalance;
};
export type ReservePaymentResult = {
    ok: true;
    row: SpendLedgerRow;
    ledger: SpendLedgerFile;
} | {
    ok: false;
    refusal: SpendLedgerRefusal;
};
/** Rules-file USD caps, rounded down to whole micro-dollars (same tolerance as spend-guard limitMicros). */
export declare function usdCapToMicros(capUsd: number): bigint;
export declare function reservePaymentOnLedger(ledger: SpendLedgerFile, input: ReservePaymentInput): ReservePaymentResult;
export type FinishPaymentInput = {
    nowMs: number;
    rowId: string;
    outcome: "released" | "unknown" | {
        kind: "settled";
        delivered: boolean;
        answerPending?: boolean;
    } | {
        kind: "hold_unknown";
        sent?: boolean;
    };
};
export type FinishPaymentResult = {
    ok: true;
    ledger: SpendLedgerFile;
} | {
    ok: false;
    refusal: SpendLedgerRefusal;
};
export type FinishPaymentIfUnchangedInput = FinishPaymentInput & {
    expectedState: SpendLedgerRowState;
    expectedUpdatedAt: number;
};
export declare function finishPaymentIfUnchangedOnLedger(ledger: SpendLedgerFile, input: FinishPaymentIfUnchangedInput): FinishPaymentResult;
export declare function acknowledgeAnswerOnLedger(ledger: SpendLedgerFile, nonce: string, nowMs: number): FinishPaymentResult;
export declare function recordAnswerSavedPathOnLedger(ledger: SpendLedgerFile, nonce: string, path: string, nowMs: number): FinishPaymentResult;
export declare function finishPaymentOnLedger(ledger: SpendLedgerFile, input: FinishPaymentInput): FinishPaymentResult;
/** Sum micro-dollars for rows in the rolling day that count toward production totals. */
export declare function sumLedgerMicrosInDay(rows: SpendLedgerRow[], nowMs: number): bigint;
export type ReservePaymentOptions = {
    /** When set, §5 may call this (outside the lock) for up to five expired pending rows before a max-per-day refusal. */
    reconcileExpiredPending?: (row: SpendLedgerRow) => Promise<FinishPaymentInput["outcome"] | null>;
};
export type ApprovalHoldInput = {
    nowMs: number;
    requestKey: string;
    jobKeys: string[];
    network: string;
    testnet: boolean;
    payer: string;
    payTo: string;
    asset: string;
    host: string;
    resourceId: string;
    named: boolean;
    tool: string | null;
    allowRepeatPayment?: boolean;
};
export type BeginApprovalHoldResult = {
    ok: true;
    rowId: string;
    ledger: SpendLedgerFile;
} | {
    ok: false;
    refusal: SpendLedgerRefusal;
};
export declare function findActiveApprovalHold(rows: SpendLedgerRow[], requestKey: string, jobKeys: string[], nowMs: number): SpendLedgerRow | null;
export declare function beginApprovalHoldOnLedger(ledger: SpendLedgerFile, input: ApprovalHoldInput): BeginApprovalHoldResult;
export type FinalizeApprovalHoldInput = {
    nowMs: number;
    rowId: string;
    approvalUrl?: string;
    approvalExpiresAt?: string;
    /** Remove the hold row entirely (clear refusal or abandoned attempt). */
    drop?: boolean;
};
export type FinalizeApprovalHoldResult = {
    ok: true;
    ledger: SpendLedgerFile;
} | {
    ok: false;
    refusal: SpendLedgerRefusal;
};
export declare function finalizeApprovalHoldOnLedger(ledger: SpendLedgerFile, input: FinalizeApprovalHoldInput): FinalizeApprovalHoldResult;
export type SpendLedger = {
    reservePayment(input: Omit<ReservePaymentInput, "rules" | "rulesEnforced">, options?: ReservePaymentOptions): Promise<{
        ok: true;
        rowId: string;
    } | {
        ok: false;
        refusal: SpendLedgerRefusal;
    }>;
    finishPayment(input: FinishPaymentInput): Promise<{
        ok: true;
    } | {
        ok: false;
        refusal: SpendLedgerRefusal;
    }>;
    finishPaymentIfUnchanged(input: FinishPaymentIfUnchangedInput): Promise<{
        ok: true;
    } | {
        ok: false;
        refusal: SpendLedgerRefusal;
    }>;
    beginApprovalHold(input: ApprovalHoldInput): Promise<{
        ok: true;
        rowId: string;
    } | {
        ok: false;
        refusal: SpendLedgerRefusal;
    }>;
    finalizeApprovalHold(input: FinalizeApprovalHoldInput): Promise<{
        ok: true;
    } | {
        ok: false;
        refusal: SpendLedgerRefusal;
    }>;
    acknowledgeAnswer(input: {
        nonce: string;
        nowMs?: number;
    }): Promise<boolean>;
    recordAnswerSavedPath?(input: {
        nonce: string;
        path: string;
        nowMs?: number;
    }): Promise<boolean>;
    /**
     * Every payment row that still holds its request: the result is unclear, or the answer did not arrive or was not
     * acknowledged. Newest first. Reads only, and does not wait for a writer. `ok: false` when the ledger cannot be read.
     * Without this method a call that stops before it signs says "may_have_paid", because it cannot look.
     */
    listOpenPayments?(): Promise<{
        ok: true;
        rows: SpendLedgerRow[];
    } | {
        ok: false;
    }>;
    /**
     * Ids of the settled payments that do not hold their request any more, and in `heldIds` of those that
     * still do although the call that made them is over.
     * Reads only, and does not wait for a writer.
     * Without this method {@link spendLedgerCallStart} has only the time to compare.
     */
    listFinishedPayments?(): Promise<{
        ok: true;
        ids: string[];
        heldIds?: string[];
    } | {
        ok: false;
    }>;
};
