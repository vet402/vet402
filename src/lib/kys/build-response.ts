// ============================================================
// KYS_DISCLAIMER、KysApiResponse、buildKysResponse を export する。
// 入口: KYS_DISCLAIMER、KysApiResponse、buildKysResponse。
// ============================================================
import { attachSellerRecordReceipt } from "@/lib/receipts/verdict-receipt";
import { sellerRecordSha256, type SellerRecordCanonicalBody } from "@/lib/kys/canonical";
import type { KysSellerRecord } from "@/lib/kys/reader";

export const KYS_DISCLAIMER =
  "This document is a read of public records vet402 already publishes. It is not identity verification or a seller approval. " +
  "attempts counts payments vet402 signed, including ones with no confirmed payment and results it could not judge or caused itself. " +
  "outcomes counts this host's active Base listings by their latest vet402 purchase: unsorted is a result vet402 cannot place on the seller's side or its own, and not_tried has no purchase on Base. " +
  "corrections counts entries where vet402 corrected its own records, and is no mark against the seller.";

/** receipt を除いた本文から record_sha256 を付け、鍵があれば receipt を足す。 */
export type KysApiResponse = KysSellerRecord & {
  record_sha256: string;
  disclaimer: string;
  receipt?: import("@/lib/receipts/verdict-receipt").SellerRecordReceipt;
};

export async function buildKysResponse(record: KysSellerRecord): Promise<KysApiResponse> {
  const body: SellerRecordCanonicalBody = { ...record };
  const record_sha256 = sellerRecordSha256(body);
  const withHash = { ...body, record_sha256, disclaimer: KYS_DISCLAIMER } as KysApiResponse;
  return attachSellerRecordReceipt(withHash, {
    recordSha256: record_sha256,
    host: record.host,
    asOf: record.as_of,
  }) as Promise<KysApiResponse>;
}