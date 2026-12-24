import Link from "next/link";
import TrackedLink from "@/components/site/TrackedLink";
import { parseSellerHostParam } from "@/lib/sellers/host";
import { PRIORITY_RETEST_PAUSED, priorityRetestPriceLabel } from "@/lib/observatory/priority-retest-price";

/** 払っても良い判定は買えない（402 の terms.verdict・terms §17・docs/api と同じ文）。 */
const VERDICT_LINE = "Paying does not buy a better verdict. The new purchase can move it either way.";

/**
 * 売り手頁の有料の優先測り直しの案内（SAFE_PAY C3・2026-12-07 オーナー承認で開いた）。
 * 無料の申し込み（/sellers/plan）が残っていることを同じ行に並べる。値段は priority-retest-price.ts の定数だけを読む。
 * 2026-12-09: 止めている間（PRIORITY_RETEST_PAUSED・priority-retest-price.ts の 1 か所）は止まっている文、再開したら再開後の文。
 */
export default function PriorityRetestLine({ host, paused = PRIORITY_RETEST_PAUSED }: { host: string; paused?: boolean }) {
  const safe = parseSellerHostParam(host);
  if (!safe) return null;
  const planHref = `/sellers/plan?host=${encodeURIComponent(safe)}`;
  const free = (
    <TrackedLink className="underline" href={`${planHref}#free-remeasure`} event="seller_plan_click" props={{ target: "seller_page_free_remeasure" }}>
      The free re-measure request
    </TrackedLink>
  );
  if (paused) {
    return (
      <>
        <p className="doc-p mt-4 scroll-mt-24 border border-brand-deep px-4 py-3 font-semibold text-brand-deep" id="priority-re-measure">
          The one-off paid priority re-measure is paused. No payment is taken for it. The place ahead of other requests that
          a seller plan gives is not affected. {free} stays open.
        </p>
        <p className="doc-p">
          {VERDICT_LINE}{" "}
          <Link className="underline" href="/docs/api">
            API reference
          </Link>
          .
        </p>
      </>
    );
  }
  return (
    <p className="doc-p mt-4 scroll-mt-24" id="priority-re-measure">
      Need a sooner re-measure? A paid priority re-measure costs {priorityRetestPriceLabel()} on Base over x402. POST
      the listing URL to <code>/api/v1/sellers/priority-retest</code>. vet402 runs L0, a free check of the 402 answer, on
      the first hourly run after the paid request, then tries L1, a real paid purchase, on the hourly runs after L0, for
      up to 24 hours. The daily budget, the per-seller cap, the spending stop or a failed L0 can hold a purchase back.
      When one of them already blocks the purchase, vet402 refuses the request before it takes the payment. The request
      is done only when a paid L1 attempt made for this request is on record, and that purchase shows in the purchase
      record on this page. With no such attempt by the 24 hour mark, the request closes as expired. A listing that
      leaves the catalog after payment, or a payment vet402 could not record or confirm, closes the request as refused. For an expired or refused request, the operator
      returns the same amount of USDC by hand to the wallet that paid, within 7 days of the paid request. Read the status with{" "}
      <code>GET /api/v1/sellers/priority-retest?id=</code> and the id from the answer. {free} stays open.{" "}
      {VERDICT_LINE}{" "}
      <Link className="underline" href="/docs/api">
        API reference
      </Link>
      .
    </p>
  );
}