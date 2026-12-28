import { type SpendLedgerRow } from "./spend-ledger.js";
export type FindBuyQuoteLedgerGate = "allowed" | "blocked_pending" | "blocked_stale" | "unreadable";
/** Whether a quote may be opened for buy given ledger rows for its job. */
export declare function gateFindBuyQuoteByLedger(spendDir: string, jobKey: string, quoteIssuedAtMs: number): Promise<FindBuyQuoteLedgerGate>;
/** {@link gateFindBuyQuoteByLedger} with the ledger row that stops the quote. */
export declare function readFindBuyQuoteLedger(spendDir: string, jobKey: string, quoteIssuedAtMs: number): Promise<{
    gate: FindBuyQuoteLedgerGate;
    row: SpendLedgerRow | null;
}>;
