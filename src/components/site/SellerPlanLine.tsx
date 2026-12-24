import TrackedLink from "@/components/site/TrackedLink";
import { parseSellerHostParam } from "@/lib/sellers/host";

/** 数えられた段。null は受取を読めなかったときで、額を出さない。 */
export type SellerPlanLineOffer = { tier: string; usd: string } | null;

/**
 * One block from a seller record to the seller plan page, with the host filled in.
 * 2026-12-25: 得られること（What the plan covers の事実）を先に、値段は売り手枠のリンクだけ。無料測り直しは別リンク。
 * 枠が有効なら（activeUntil）、期限と次の測り直しの申し込みへの導線を出す。
 * 本文の列の外に置く頁（/sellers/<host>）は、呼び手が .sheet で包む。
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
          <TrackedLink
            href={`${planHref}#free-remeasure`}
            event="seller_plan_click"
            props={{ target: "seller_page_active_next" }}
            className="doc-link"
          >
            Ask for the next re-measure
          </TrackedLink>
        </p>
      ) : (
        <p className="doc-p text-[0.8125rem]">
          <span className="text-brand">Is this your listing?</span>{" "}
          <TrackedLink
            href={`${planHref}#free-remeasure`}
            event="seller_plan_click"
            props={{ target: "seller_page_free_remeasure" }}
            className="doc-link"
          >
            Ask vet402 to buy from it again, free
          </TrackedLink>
          . With a seller plan, re-measure requests for this host are taken ahead of others, and vet402 can queue a paid
          test about once a week. The plan page lists the limits.{" "}
          {offer ? (
            <TrackedLink href={planHref} event="seller_plan_click" props={{ target: "seller_page_plan" }} className="doc-link">
              See the seller plan: {offer.usd} USDC for 30 days
            </TrackedLink>
          ) : (
            <TrackedLink href={planHref} event="seller_plan_click" props={{ target: "seller_page_plan" }} className="doc-link">
              See the seller plan
            </TrackedLink>
          )}
          .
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
