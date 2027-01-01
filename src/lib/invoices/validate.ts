// ============================================================
// 署名窓と請求期限の検査（settle の前。設計 r3 §2）。
// ============================================================

export const INVOICE_MAX_TIMEOUT_SECONDS = 60;

/** 請求が期限切れか（expires_at <= now）。 */
export function invoiceExpiredAt(expiresAt: Date, now: Date): boolean {
  return expiresAt.getTime() <= now.getTime();
}

/**
 * 送ってよい署名の窓（秒）: validAfter < now かつ now + minLeft <= validBefore <= now + 60 かつ validBefore <= 請求の期限。
 * USDC は now > validAfter と now < validBefore を求める。
 */
export function signatureWindowOk(input: {
  validAfterSec: number;
  validBeforeSec: number;
  expiresAt: Date;
  now: Date;
  minLeftSec: number;
}): boolean {
  const nowSec = Math.floor(input.now.getTime() / 1000);
  return (
    input.validAfterSec < nowSec &&
    input.validBeforeSec >= nowSec + input.minLeftSec &&
    input.validBeforeSec <= nowSec + INVOICE_MAX_TIMEOUT_SECONDS &&
    input.validBeforeSec * 1000 <= input.expiresAt.getTime()
  );
}

/** ブロック H で戻してよい: 深さ 12 以上かつ nonce 未使用かつ H.timestamp >= validBefore。 */
export function canReleaseInvoiceAtBlock(input: {
  nonceUsed: boolean;
  blockTimestampSec: number;
  validBeforeSec: number;
  confirmations: number;
}): boolean {
  return (
    input.confirmations >= 12 && !input.nonceUsed && input.blockTimestampSec >= input.validBeforeSec
  );
}
