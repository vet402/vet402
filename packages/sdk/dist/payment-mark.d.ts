import type { SpendLedgerRow } from "./spend-ledger.js";
/** EVM nonce or Solana memo: the mark callers pass as `nonce` after payment. */
export declare function paymentMarkFromLedgerRow(row: SpendLedgerRow): string | null;
export declare function ledgerRowMatchesPaymentMark(row: SpendLedgerRow, mark: string): boolean;
