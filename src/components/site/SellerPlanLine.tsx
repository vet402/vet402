import TrackedLink from "@/components/site/TrackedLink";
import { parseSellerHostParam } from "@/lib/sellers/host";

/** One line from a seller record to the reservation page, with the host filled in. */
export function SellerPlanLine({ host }: { host: string }) {
  const safe = parseSellerHostParam(host);
  if (!safe) return null;
  return (
    <p className="doc-p text-[0.8125rem]">
      {/* 2026-12-08: counted as seller_plan_click (page group and "internal" only, not the host). */}
      <TrackedLink
        href={`/sellers/plan?host=${encodeURIComponent(safe)}`}
        event="seller_plan_click"
        className="doc-link"
      >
        Is this your listing? Ask for a free re-measure, or see 99 USDC for 30 days
      </TrackedLink>
    </p>
  );
}
