/** 有料一括 GET /api/v1/price-reference/bulk。既定 false で決済経路に入らない。 */
export function priceReferenceBulkEnabled(): boolean {
  return process.env.PRICE_REFERENCE_BULK_ENABLED?.trim().toLowerCase() === "true";
}

export const PRICE_REFERENCE_SIGNATURE_TTL_SECONDS = 300;