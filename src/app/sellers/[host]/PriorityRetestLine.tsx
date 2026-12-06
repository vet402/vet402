import Link from "next/link";
import { parseSellerHostParam } from "@/lib/sellers/host";
import { priorityRetestPriceLabel } from "@/lib/observatory/priority-retest-price";

/**
 * 売り手頁の有料の優先測り直しの案内（SAFE_PAY C3・2026-12-07 オーナー承認で開いた）。
 * 無料の申し込み（/sellers/plan）が残っていることを同じ行に並べる。値段は priority-retest-price.ts の定数だけを読む。
 */
export default function PriorityRetestLine({ host }: { host: string }) {
  const safe = parseSellerHostParam(host);
  if (!safe) return null;
  return (
    <p className="doc-p mt-4 scroll-mt-24" id="priority-re-measure">
      Need a sooner re-measure? A paid priority re-measure costs {priorityRetestPriceLabel()} on Base over x402. POST
      the listing URL to <code>/api/v1/sellers/priority-retest</code>, and vet402 runs L0 within 1 hour and L1 within
      24 hours.{" "}
      <Link className="underline" href={`/sellers/plan?host=${encodeURIComponent(safe)}`}>
        The free re-measure request
      </Link>{" "}
      stays open. Paying does not change a verdict.{" "}
      <Link className="underline" href="/docs/api">
        API reference
      </Link>
      .
    </p>
  );
}
