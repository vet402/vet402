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
  // 2026-12-09 オーナー決定で有料の優先測り直しを止めている間は、払う案内を出さない。
  void priorityRetestPriceLabel;
  return (
    <p className="doc-p mt-4 scroll-mt-24" id="priority-re-measure">
      Need a sooner re-measure? The paid priority re-measure is paused while vet402 fixes how it schedules the
      purchase, and no payment is taken.{" "}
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
