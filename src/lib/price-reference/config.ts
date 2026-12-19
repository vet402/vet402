/** P2-2 公開面。PRICE_REFERENCE_ENABLED だけを読む。既定 off。 */
export function priceReferenceEnabled(): boolean {
  return process.env.PRICE_REFERENCE_ENABLED?.trim().toLowerCase() === "true";
}

/** 有料一括 GET /api/v1/price-reference/bulk。本体 on かつ PRICE_REFERENCE_BULK_ENABLED が true のときだけ。 */
export function priceReferenceBulkEnabled(): boolean {
  return priceReferenceEnabled() && process.env.PRICE_REFERENCE_BULK_ENABLED?.trim().toLowerCase() === "true";
}

export const PRICE_REFERENCE_SIGNATURE_TTL_SECONDS = 300;
