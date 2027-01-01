/** 既定は切。切の間、/inv/* と /api/v1/payment-requests は 404 で、DB に触らない。 */
export function invoicePagesEnabled(): boolean {
  return ["true", "1", "on", "yes"].includes((process.env.INVOICE_PAGES_ENABLED ?? "").trim().toLowerCase());
}

/** 402 が頼む署名の長さ。受け付ける上限（INVOICE_MAX_TIMEOUT_SECONDS）より短くして、払い手の時計の進みを吸収する。 */
export const INVOICE_ASKED_TIMEOUT_SECONDS = 50;
/** 署名の期限を、請求の期限のこの秒数前までにする。 */
export const INVOICE_EXPIRY_MARGIN_SECONDS = 5;
/** 決済を始めるのに要る、署名の残り時間。 */
export const INVOICE_MIN_VALIDITY_SECONDS = 6;
export const INVOICE_PAYMENT_HEADER_MAX_CHARS = 8_190;
/** 要求が始まってからこの時間を過ぎたら、決済を始めない（facilitator の 15 秒が maxDuration 60 秒に収まる）。 */
export const INVOICE_SETTLE_START_BY_MS = 38_000;
/** 決済の後、チェーンが 12 ブロック進むのを待つ長さと、要求全体の終わり。 */
export const INVOICE_CONFIRM_WAIT_MS = 12_000;
export const INVOICE_ANSWER_BY_MS = 55_000;
