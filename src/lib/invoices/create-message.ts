// 請求を作る・取り消す・一覧の署名本文（EIP-191）。ブラウザでも使える（Node 専用 API なし）。

export type PaymentRequestMessageFields = {
  network: string;
  payTo: string;
  amountDisplay: string;
  expiresAt: string;
  noteSha256Hex: string;
  issued: string;
};

export function paymentRequestMessage(fields: PaymentRequestMessageFields): string {
  return [
    "vet402.com payment request",
    `network: ${fields.network}`,
    `pay to: ${fields.payTo.toLowerCase()}`,
    `amount: ${fields.amountDisplay} USDC`,
    `expires: ${fields.expiresAt}`,
    `note sha256: ${fields.noteSha256Hex}`,
    `issued: ${fields.issued}`,
    "This signature does not move funds. It creates a page that asks others to pay this wallet.",
  ].join("\n");
}

export function cancelPaymentRequestMessage(input: { id: string; issued: string }): string {
  return [
    "vet402.com cancel payment request",
    `id: ${input.id}`,
    `issued: ${input.issued}`,
    "This signature does not move funds.",
  ].join("\n");
}

export function listPaymentRequestsMessage(input: { wallet: string; issued: string }): string {
  return [
    "vet402.com list payment requests",
    `wallet: ${input.wallet.toLowerCase()}`,
    `issued: ${input.issued}`,
    "This signature does not move funds.",
  ].join("\n");
}
