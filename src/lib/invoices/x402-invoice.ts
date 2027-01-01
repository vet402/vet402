// ============================================================
// 請求の 402。網・額・宛先・契約は台帳の行だけから作る。店の文は入れない。
// ============================================================
import { SITE_URL } from "@/lib/site-url";
import { b64json, type BaseUsdcPaymentRequirements } from "@/lib/x402/base-usdc";
import { INVOICE_CHAINS } from "./chains";
import { INVOICE_ASKED_TIMEOUT_SECONDS, INVOICE_EXPIRY_MARGIN_SECONDS, INVOICE_MIN_VALIDITY_SECONDS } from "./config";
import { invoicePayToForProtocol, x402DescriptionForInvoice } from "./offer-fields";
import type { InvoiceRow } from "./types";

/** 要求の Host でなく、決まった住所。署名つきの offer.json にも同じ物が入る。 */
export const invoiceUrl = (id: string) => `${SITE_URL}/inv/${id}`;

/** 支払いを頼める残り時間が無ければ null。 */
export function invoiceRequirements(row: InvoiceRow, now: Date): BaseUsdcPaymentRequirements | null {
  const chain = INVOICE_CHAINS[row.network];
  if (!chain || chain.usdc !== row.asset) return null;
  const left = Math.floor((row.expiresAt.getTime() - now.getTime()) / 1000) - INVOICE_EXPIRY_MARGIN_SECONDS;
  const maxTimeoutSeconds = Math.min(INVOICE_ASKED_TIMEOUT_SECONDS, left);
  if (maxTimeoutSeconds < INVOICE_MIN_VALIDITY_SECONDS) return null;
  return {
    scheme: "exact",
    network: row.network,
    amount: row.amountAtomic,
    asset: row.asset,
    payTo: invoicePayToForProtocol(row),
    maxTimeoutSeconds,
    extra: { name: chain.usdcName, version: "2" },
  };
}

export function invoicePaymentRequiredHeader(row: InvoiceRow, accept: BaseUsdcPaymentRequirements, error?: string): string {
  return b64json({
    x402Version: 2,
    ...(error ? { error } : {}),
    resource: { url: invoiceUrl(row.id), description: x402DescriptionForInvoice(row), mimeType: "text/html" },
    accepts: [accept],
  });
}
