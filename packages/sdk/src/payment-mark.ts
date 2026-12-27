import type { SpendLedgerRow } from "./spend-ledger.js";

/** EVM nonce or Solana memo: the mark callers pass as `nonce` after payment. */
export function paymentMarkFromLedgerRow(row: SpendLedgerRow): string | null {
  if (row.evm !== null) return row.evm.nonce;
  if (row.svm !== null) return row.svm.memo;
  return null;
}

export function ledgerRowMatchesPaymentMark(row: SpendLedgerRow, mark: string): boolean {
  if (row.answerPending !== true) return false;
  const got = paymentMarkFromLedgerRow(row);
  return got !== null && got === mark;
}