// ============================================================
// offer.json / 402 の支払い先は台帳の pay_to。店の文は別欄（試験 9）。
// ============================================================
import type { InvoiceRow } from "./types";
import { INVOICE_X402_DESCRIPTION } from "./constants";

export function invoicePayToForProtocol(row: Pick<InvoiceRow, "payTo" | "merchantText">): string {
  return row.payTo;
}

export function x402DescriptionForInvoice(_row: Pick<InvoiceRow, "merchantText">): string {
  return INVOICE_X402_DESCRIPTION;
}

export function offerJsonFields(row: InvoiceRow, invoiceUrl: string) {
  return {
    v: 1,
    invoiceId: row.id,
    url: invoiceUrl,
    network: row.network,
    asset: row.asset,
    payTo: row.payTo,
    amountAtomic: row.amountAtomic,
    expiresAt: row.expiresAt.toISOString(),
    merchantText: row.merchantText,
    kid: row.offerKid,
  };
}