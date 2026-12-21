import TrackedLink from "@/components/site/TrackedLink";
import { parseSellerHostParam } from "@/lib/sellers/host";
import { sellerPlanPriceLabel } from "@/lib/sellers/seller-plan-labels";

/** 数えられた段。null は受取を読めなかったときで、額を出さない。 */
export type SellerPlanLineOffer = { tier: string; usd: string } | null;

/**
 * One line from a seller record to the seller plan page, with the host filled in.
 * 2026-12-16: 値段は「Seller plan: N USDC for 30 days」で1回だけ書く。
 * 枠が有効なら（activeUntil）、期限と次の測り直しの申し込みへの導線を出す。
 * 本文の列の外に置く頁（/sellers/<host>）は、呼び手が .sheet で包む。
 * 2026-12-21 funnel loop (r2): `badge` adds a same-page link to #badge. Pass it only where the page renders
 * SellerHostBadgeSection (the Base detail branch of /sellers/[host]).
 */
export function SellerPlanLine({
  host,
  offer = null,
  activeUntil = null,
  badge = false,
}: {
  host: string;
  offer?: SellerPlanLineOffer;
  activeUntil?: string | null;
  badge?: boolean;
}) {
  const safe = parseSellerHostParam(host);
  if (!safe) return null;
  const planHref = `/sellers/plan?host=${encodeURIComponent(safe)}`;
  return (
    <>
      {activeUntil ? (
        <p className="doc-p text-[0.8125rem]">
          Seller plan active until {activeUntil} UTC.{" "}
          {/* 2026-12-08: counted as seller_plan_click (page group and "internal" only, not the host). */}
          <TrackedLink href={`${planHref}#free-remeasure`} event="seller_plan_click" className="doc-link">
            Ask for the next re-measure
          </TrackedLink>
        </p>
      ) : (
        <p className="doc-p text-[0.8125rem]">
          {/* 2026-12-08: counted as seller_plan_click (page group and "internal" only, not the host). */}
          <TrackedLink href={planHref} event="seller_plan_click" className="doc-link">
            {offer
              ? `Is this your listing? ${sellerPlanPriceLabel(offer.usd)}. Or ask for a free re-measure`
              : "Is this your listing? Ask for a free re-measure, or see the seller plan for this host"}
          </TrackedLink>
        </p>
      )}
      {badge ? (
        <p className="doc-p text-[0.8125rem]">
          <a href="#badge" className="doc-link">
            Copy the record badge for your docs
          </a>
        </p>
      ) : null}
    </>
  );
}
