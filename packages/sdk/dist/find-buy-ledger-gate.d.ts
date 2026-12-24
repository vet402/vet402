export type FindBuyQuoteLedgerGate = "allowed" | "blocked" | "unreadable";
/** Whether a quote may be opened for buy given ledger rows for its job. */
export declare function gateFindBuyQuoteByLedger(spendDir: string, jobKey: string, quoteIssuedAtMs: number): Promise<FindBuyQuoteLedgerGate>;
