/** MCP stdio may still be clearing `answerPending` on disk while the client already sent the next tool call. */
/** Marks one in-flight response write + journal/ledger ack. Call the returned function when finished (success or failed write). */
export declare function beginAnswerAckClearing(): () => void;
/** Payment tools call this before reading the journal or spend ledger. */
export declare function waitBeforeReadingPaymentStores(): Promise<void>;
