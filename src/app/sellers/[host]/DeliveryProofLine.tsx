import Link from "next/link";
import { getDb } from "@/lib/db/client";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { deliveryProofReportsText, SAFEPAY_DOCS_PATH, safepayReportCountsForHost, type SafepayReportCounts } from "@/lib/safepay-reports/read";

/**
 * 売り手頁の「届けた」の証明の 1 行（SAFE_PAY C4・2026-12-06）。
 * vet402 自身の購入の受領証（既存の /api/v1/receipts）と、safePay の買い手の報告の数（B4）へ辿れるようにする。
 * 出すのは数だけ。報告の本文・買い手・tx は出さない。報告の表がまだ無い間は「受付前」と書く。
 * バッジ（SellerHostBadgeSection）のリンク先はこの頁で、この行は #delivery-proof で開ける。
 */

export default async function DeliveryProofLine({ host, listingUrl }: { host: string; listingUrl: string | null }) {
  let counts: SafepayReportCounts | "not_open" | null = null;
  try {
    counts = await safepayReportCountsForHost(getDb(), host);
  } catch (error) {
    logServerErrorSafe("sellers.delivery-proof", error);
    counts = null;
  }
  return (
    <p className="doc-p mt-6 scroll-mt-24" id="delivery-proof">
      Delivery proof:{" "}
      {listingUrl ? (
        <a className="underline" href={`/api/v1/receipts?url=${encodeURIComponent(listingUrl)}`}>
          signed receipts of vet402&apos;s purchases
        </a>
      ) : (
        <Link className="underline" href="/docs/receipts">
          signed receipts of vet402&apos;s purchases
        </Link>
      )}{" "}
      from {host}. {deliveryProofReportsText(counts)}{" "}
      <Link className="underline" href={SAFEPAY_DOCS_PATH}>
        How buyer reports work
      </Link>
      .
    </p>
  );
}
