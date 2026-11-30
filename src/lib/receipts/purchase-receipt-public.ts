// purchase_receipt.v1 を公開する面（API・日ごとの jsonl・MCP・/docs/receipts）が共有する語（2026-11-30 A-L4・A-W3）。
import type { PublishedPurchaseReceipt } from "@/lib/receipts/purchase-receipt-store";

export const PURCHASE_RECEIPT_DOCS = "https://vet402.com/docs/receipts";
export const PURCHASE_RECEIPT_LICENSE = "CC-BY-4.0";
export const PURCHASE_RECEIPT_LICENSE_URL = "https://creativecommons.org/licenses/by/4.0/";
export const PURCHASE_RECEIPT_JWKS_URL = "https://vet402.com/.well-known/vet402-keys.json";

/** 1 行で読む人のための 3 段の確かめ方。詳しい手順は /docs/receipts#verify。 */
export const PURCHASE_RECEIPT_CHECKS = [
  "signature: Ed25519 over the UTF-8 bytes of vet402-purchase-receipt.v1. followed by JCS(receipt), with the key in vet402-keys.json named by signature.kid",
  "terms_hash: sha256 of JCS of v, resource_key, method, network, asset, scheme, amount (amount_quoted) and pay_to, after x402-terms.v1:",
  "day_root: the line purchase-receipt:v1:<receipt_sha256> is in the ledger payload of anchor.day, and that payload hashes to the published root",
] as const;

export type PurchaseReceiptJsonlLine = PublishedPurchaseReceipt & { checks: readonly string[]; documentation: string };

export function purchaseReceiptJsonlLine(r: PublishedPurchaseReceipt): PurchaseReceiptJsonlLine {
  return { ...r, checks: PURCHASE_RECEIPT_CHECKS, documentation: `${PURCHASE_RECEIPT_DOCS}#verify` };
}

export function purchaseReceiptsJsonl(receipts: readonly PublishedPurchaseReceipt[]): string {
  return receipts.map((r) => `${JSON.stringify(purchaseReceiptJsonlLine(r))}\n`).join("");
}
