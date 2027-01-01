// ============================================================
// Invoice 台帳の型（S7-1。入口・402 は無い）。
// ============================================================

export type InvoiceStatus = "draft" | "open" | "settling" | "paid" | "expired" | "cancelled";

export type InvoiceCancelReason = "seller" | "wallet_blocked";

export type InvoiceRow = {
  id: string;
  sellerId: string;
  network: string;
  asset: string;
  payTo: string;
  amountAtomic: string;
  expiresAt: Date;
  status: InvoiceStatus;
  boundPaymentKey: string | null;
  paidTx: string | null;
  paidPayer: string | null;
  offerKid: string | null;
  merchantText: string;
  refundTx: string | null;
  cancelReason: InvoiceCancelReason | null;
  createdAt: Date;
  openedAt: Date | null;
  paidAt: Date | null;
  cancelledAt: Date | null;
};

/** 請求を取れた証。claim() には必ずこれを渡す。 */
export type InvoiceTakeProof = {
  readonly kind: "invoice-take";
  readonly invoiceId: string;
  readonly paymentKey: string;
};

export type InvoiceAuthKey = {
  network: string;
  payer: string;
  nonce: string;
};

export function paymentKeyOf(k: InvoiceAuthKey): string {
  return `${k.network}:${k.payer}:${k.nonce}`;
}

export type ChainBlockHead = {
  hash: string;
  timestamp: number;
  confirmations: number;
};

export type ChainTransferView =
  | { kind: "matched"; tx: string; from: string; to: string; amountAtomic: string; asset: string }
  | { kind: "other"; tx: string; reachedPayTo: boolean }
  | { kind: "canceled"; tx: string }
  | { kind: "unknown" };

export type ChainPaymentView = {
  block: ChainBlockHead;
  nonceUsed: boolean;
  nonceTx: string | null;
  transfer: ChainTransferView;
};

export type InvoiceChainReader = (input: {
  network: string;
  payer: string;
  nonce: string;
  asset: string;
  payTo: string;
  amountAtomic: string;
  validBefore: number;
}) => Promise<ChainPaymentView | null>;