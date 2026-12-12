import TrackedLink from "@/components/site/TrackedLink";
import { parseSellerHostParam } from "@/lib/sellers/host";

/** 数えられた段。null は受取を読めなかったときで、額を出さない。 */
export type SellerPlanLineOffer = { tier: string; usd: string } | null;

/** One line from a seller record to the reservation page, with the host filled in. */
export function SellerPlanLine({ host, offer = null }: { host: string; offer?: SellerPlanLineOffer }) {
  const safe = parseSellerHostParam(host);
  if (!safe) return null;
  const price = offer
    ? `tier ${offer.tier} at ${offer.usd} USDC for 30 days`
    : "the seller plan for this host";
  return (
    <p className="doc-p text-[0.8125rem]">
      {/* 2026-12-08: counted as seller_plan_click (page group and "internal" only, not the host). */}
      <TrackedLink
        href={`/sellers/plan?host=${encodeURIComponent(safe)}`}
        event="seller_plan_click"
        className="doc-link"
      >
        Is this your listing? Ask for a free re-measure, or see {price}
      </TrackedLink>
    </p>
  );
}
