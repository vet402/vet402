import { createHash } from "node:crypto";
import type { Hex } from "viem";

/** sha256 ダイジェスト先頭 16 バイトを UUID（版 8・variant 10）にする。 */
export function uuidFromSha256Prefix(digest: Buffer): string {
  const h = digest.subarray(0, 16).toString("hex");
  const v = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${v}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export function paymentRequestIdFromSignature(signature: Hex): string {
  const bytes = Buffer.from(signature.slice(2), "hex");
  return uuidFromSha256Prefix(createHash("sha256").update("vet402-payment-request:").update(bytes).digest());
}

export function sellerIdFromPayTo(payTo: string): string {
  return uuidFromSha256Prefix(createHash("sha256").update(`vet402-request-wallet:${payTo.toLowerCase()}`).digest());
}