// KYS 応答の record_sha256（receipt を除いた本文の正準 JSON）。
import { sortKeysDeep } from "@/lib/listings/stable-json";
import { sha256Hex } from "@/lib/receipts/verdict-receipt";

/** receipt・record_sha256 を除いた KYS 本文の型（sha256 の入力）。 */
export type SellerRecordCanonicalBody = Record<string, unknown>;

/** 鍵を再帰的にソートした JSON（空白なし）。 */
export function sellerRecordCanonicalJson(body: SellerRecordCanonicalBody): string {
  return JSON.stringify(sortKeysDeep(body));
}

/** 正準 JSON の UTF-8 sha256（小文字 hex）。 */
export function sellerRecordSha256(body: SellerRecordCanonicalBody): string {
  return sha256Hex(sellerRecordCanonicalJson(body));
}