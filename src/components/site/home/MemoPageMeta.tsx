import Link from "next/link";
import { liveStatusLabel } from "@/lib/about/live-status-label";
import { buildMonth } from "@/lib/build-month";

export function MemoPageMeta({
  latestPurchaseAt,
  readAt,
}: {
  latestPurchaseAt: string | null;
  readAt: string | null;
}) {
  const statusValue = liveStatusLabel(latestPurchaseAt, readAt);
  return (
    <div className="page-meta mt-8 max-sm:gap-2 max-sm:leading-[1.3] sm:mt-10">
      <div className="page-meta-col">
        <span>The vet402 memo</span>
        <span>
          Status: <span className="text-signal">{statusValue}</span>
        </span>
        <span>
          <Link
            href="/ethonline"
            className="doc-link"
            title="payOrRefuse, built on vet402, won the Bazantic prize at ETHOnline 2026. The submission page: one command, the documents in reading order, the disclosure"
          >
            ETHOnline 2026: payOrRefuse won Bazantic →
          </Link>
        </span>
      </div>
      <div className="page-meta-col">
        <span>vet402</span>
        <span>{buildMonth()}</span>
        <span>
          <Link
            href="#methodology"
            className="doc-link"
            title="The 0–100 score is an older opinion signal, not a measurement or a guarantee — see section 2.1"
          >
            How the older score relates to L0–L2
          </Link>
        </span>
      </div>
    </div>
  );
}