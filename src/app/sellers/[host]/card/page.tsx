import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { pageMetadata } from "@/lib/seo";
import { sellerItemPageJsonLd, sellerPurchaseRecordDatasetJsonLd } from "@/lib/sellers/seller-json-ld";
import { safeJsonLd } from "@/lib/util/json-ld";
import { PUBLIC_READ_REVALIDATE } from "@/lib/observatory/public-read-revalidate";
import { resolveSellerPage, sellerHeadline, type SellerPageData } from "@/lib/sellers/board";
import {
  getPurchasedHostsCached,
  getSellerBoardCached,
  getSellerDetailCached,
  getSellerOtherChainsCached,
} from "@/lib/sellers/cached";
import { parseSellerHostParam } from "@/lib/sellers/host";
import { loadSellerPageReputationCrossLink } from "@/lib/sellers/reputation";
import { getIndexableSellerHostsCached } from "@/lib/sellers/seller-index";
import {
  SellerDetailView,
  SellerOtherChainsView,
  SellersNotice,
  sellerHeading,
  sellerDescription,
  sellerPath,
  UNDER_RECHECK,
} from "@/components/site/sellers/SellersViews";
import SellerCalledVsDeliveredSection from "@/components/site/sellers/SellerCalledVsDeliveredSection";
import SellerDeliveryCalendar from "@/components/site/sellers/SellerDeliveryCalendar";
import SellerErc8004Section from "@/components/site/sellers/SellerErc8004Section";
import SellerRefundSection from "@/components/site/sellers/SellerRefundSection";
import { VerdictCard } from "@/components/site/verdict/VerdictCard";
import { checkApiUrl, fetchCheckJson } from "@/lib/verdict/fetch-check";
import { primaryListingUrl } from "@/lib/verdict/card-data";
import { previewRouteBlockedInProduction } from "@/lib/verdict/preview-gate";
import { parseHttpsUrlParam } from "@/lib/verdict/preview-api-origin";
import { verdictCheckOrigin } from "@/lib/verdict/request-origin";

const LOADERS = {
  board: getSellerBoardCached,
  detail: getSellerDetailCached,
  purchasedHosts: getPurchasedHostsCached,
  otherChains: getSellerOtherChainsCached,
};

const RECORD_UNAVAILABLE = "Record details are not available in this preview.";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ host: string }>; searchParams: Promise<{ page?: string; url?: string }> };

async function sellerIndexGateForHost(host: string): Promise<boolean> {
  const allowed = await getIndexableSellerHostsCached().catch(() => [] as string[]);
  return allowed.includes(host);
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  if (previewRouteBlockedInProduction()) {
    return pageMetadata({
      title: "Not found",
      description: "This preview page is not published on production.",
      path: "/sellers",
      noindex: true,
    });
  }
  const { host: raw } = await params;
  const host = parseSellerHostParam(raw);
  if (!host) notFound();
  return pageMetadata({
    title: `Verdict card preview · ${host}`,
    description: `Preview layout for vet402 seller records of ${host}. Not indexed.`,
    path: `/sellers/${host}/card`,
    noindex: true,
  });
}

export default async function SellerCardPreviewPage({ params, searchParams }: Props) {
  if (previewRouteBlockedInProduction()) notFound();

  const { host: raw } = await params;
  const host = parseSellerHostParam(raw);
  if (!host) notFound();

  const { page: rawPage, url: rawUrl } = await searchParams;
  const queryUrl = parseHttpsUrlParam(rawUrl);
  const origin = await verdictCheckOrigin();

  let data: SellerPageData | null = null;
  let ledgerUnreadable = false;
  try {
    data = await resolveSellerPage(host, LOADERS);
  } catch (error) {
    if (error && typeof error === "object" && "digest" in error) throw error;
    ledgerUnreadable = true;
  }

  if (data?.kind === "none") notFound();

  if (!data || ledgerUnreadable) {
    const listingUrl = queryUrl;
    if (!listingUrl) {
      return (
        <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
          <SellersNotice title={host}>
            {ledgerUnreadable
              ? "Reading the ledger failed. Add an https listing with ?url= on this preview route, or reload in a minute."
              : "No seller record is available for this host in preview."}
          </SellersNotice>
        </main>
      );
    }
    const check = await fetchCheckJson(listingUrl, origin);
    const checkUrl = checkApiUrl(origin, listingUrl);
    return (
      <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
        {check ? (
          <VerdictCard check={check} checkedUrl={listingUrl} checkApiUrl={checkUrl} host={host} compact />
        ) : (
          <SellersNotice title={host}>
            vet402 could not read a check answer for this URL right now.
          </SellersNotice>
        )}
        <p className="doc-note mx-auto mt-4 max-w-[70ch]">
          Preview only (not on production). Ledger sections are omitted when the database is not connected.
        </p>
        <p className="doc-note mx-auto mt-8 max-w-[70ch] border-t border-hair pt-6">{RECORD_UNAVAILABLE}</p>
      </main>
    );
  }

  if (data.kind === "other_chains") {
    return (
      <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
        <p className="doc-note mx-auto mb-4 max-w-[70ch]">
          Preview verdict card for hosts without a Base listing is not built yet.{" "}
          <Link href={`/sellers/${host}`} className="underline">
            Open the standard record
          </Link>
          .
        </p>
        <SellerOtherChainsView other={data.other} />
      </main>
    );
  }

  const detail = data.detail;
  const listingUrl = queryUrl ?? primaryListingUrl(detail);
  const check = listingUrl ? await fetchCheckJson(listingUrl, origin) : null;
  const checkUrl = listingUrl ? checkApiUrl(origin, listingUrl) : null;

  const indexable = await sellerIndexGateForHost(detail.host);
  const reputationSummaryHref = await loadSellerPageReputationCrossLink(detail).catch(() => null);
  const page = Math.max(1, Math.trunc(Number(rawPage ?? "1")) || 1);
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const path = sellerPath(detail.host);
  const head = sellerHeadline(detail);
  const pageName = sellerHeading(detail.host, head.at, head.chain);
  const pageDescription = sellerDescription(detail.host, head.chain);
  const structuredData = indexable
    ? [
        sellerItemPageJsonLd(detail, path, pageName, pageDescription, head.at),
        sellerPurchaseRecordDatasetJsonLd(detail),
      ]
    : [];

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      {structuredData.map((doc, i) => (
        <script
          key={i}
          type="application/ld+json"
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: safeJsonLd(doc) }}
        />
      ))}
      {check && listingUrl && checkUrl ? (
        <VerdictCard check={check} checkedUrl={listingUrl} checkApiUrl={checkUrl} host={detail.host} compact />
      ) : (
        <SellersNotice title={detail.host}>
          vet402 could not read a check answer for this host right now. The ledger sections below still load from cache.
        </SellersNotice>
      )}
      <p className="doc-note mx-auto mt-4 max-w-[70ch]">
        Preview only (not on production). Compare with{" "}
        <Link href={path} className="underline">
          the standard seller record
        </Link>
        .
      </p>
      <div className="mx-auto mt-8 max-w-[70ch] border-t border-hair pt-6">
        {detail.hasConfirmedSeller && (
          <p className="doc-note mb-4">
            Which side a failure is on is still under review, and the review has no set date. Rows on the seller&apos;s
            side are marked &ldquo;{UNDER_RECHECK}&rdquo; below. A card with a computed time gives the earliest time
            vet402 can buy that listing again. If an attribution turns out wrong, the correction is published on{" "}
            <a className="underline" href="/corrections">
              /corrections
            </a>
            .
          </p>
        )}
        <SellerDetailView
          detail={detail}
          page={page}
          now={Date.parse(detail.fetchedAt)}
          revalidateSec={PUBLIC_READ_REVALIDATE}
          afterSummary={
            <>
              {reputationSummaryHref ? (
                <p className="doc-p">
                  A shorter delivery summary for this host is on the{" "}
                  <Link href={reputationSummaryHref} className="underline">
                    indexed reputation page
                  </Link>
                  .
                </p>
              ) : null}
              <SellerCalledVsDeliveredSection host={detail.host} />
              <SellerRefundSection host={detail.host} />
              <SellerErc8004Section host={detail.host} />
              <SellerDeliveryCalendar detail={detail} />
            </>
          }
        />
      </div>
    </main>
  );
}