import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { breadcrumbJsonLd, pageMetadata } from "@/lib/seo";
import { sellerDataModifiedAt, sellerItemPageJsonLd, sellerPurchaseRecordDatasetJsonLd } from "@/lib/sellers/seller-json-ld";
import { safeJsonLd } from "@/lib/util/json-ld";
import { applySellerShareMeta } from "@/lib/og/seller-og";
import { loadSellerOgSignal } from "@/lib/og/seller-og-signal";
import { PUBLIC_READ_REVALIDATE } from "@/lib/observatory/public-read-revalidate";
import {
  resolveSellerPage,
  sellerHeadline,
  sellerLastBoughtHeadline,
  sellerNonBaseListings,
  type SellerPageData,
} from "@/lib/sellers/board";
import type { SellerLostSales } from "@/lib/sellers/lost-sales";
import {
  getPurchasedHostsCached,
  getSellerBoardCached,
  getSellerDetailCached,
  getSellerLostSalesCached,
  getSellerOtherChainsCached,
  readSellerDetailListingsPageSlice,
} from "@/lib/sellers/cached";
import { parseSellerHostParam } from "@/lib/sellers/host";
import { loadSellerPageReputationCrossLink } from "@/lib/sellers/reputation";
import { getIndexableSellerHostsCached } from "@/lib/sellers/seller-index";
import {
  SellerDetailView,
  SellerOtherChainsView,
  SellerNonBaseListingsSection,
  SellersNotice,
  sellerHeading,
  sellerOtherChainsTitle,
  sellerDescription,
  sellerPageTitle,
  sellerPath,
  UNDER_RECHECK,
} from "@/components/site/sellers/SellersViews";
import TrackView from "@/components/site/TrackView";
import SellerCalledVsDeliveredSection from "@/components/site/sellers/SellerCalledVsDeliveredSection";
import SellerDeliveryCalendar from "@/components/site/sellers/SellerDeliveryCalendar";
import SellerHostBadgeSection from "@/components/site/sellers/SellerHostBadgeSection";
import { SellerVerdictCard } from "@/components/site/verdict/SellerVerdictCard";
import { primaryListingUrl } from "@/lib/verdict/card-data";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import SellerRefundSection from "@/components/site/sellers/SellerRefundSection";
import SellerErc8004Section from "@/components/site/sellers/SellerErc8004Section";
import { SellerPlanLine } from "@/components/site/SellerPlanLine";
import { readSellerPlanHostStatus } from "@/lib/sellers/seller-plan-status";
import RetestRequestsSection from "./RetestRequestsSection";
import DisputesSection from "./DisputesSection";
import DeliveryProofLine from "./DeliveryProofLine";
import PriorityRetestLine from "./PriorityRetestLine";
import { isRecordsUnread, readDecoration, readRecord } from "@/lib/public/records-read";
import { PublicRecordsFailedPage } from "@/components/site/PublicRecordsFailedPage";

/**
 * /sellers/[host] — one seller's Base listings, each with its latest purchase, what vet402 saw,
 * what to fix and whose side the failure was on (2026-09-28).
 *
 * A host that is not on the cached board is a 404 before any per-host query runs, so random
 * hosts cost no database read. The per-host read is cached per host (cached.ts).
 *
 * 2026-09-29: a host with no active Base listing but with L1 purchase rows (e.g. bought on Arc)
 * gets a short page linking each listing's record instead of a 404. The gate is the cached set of
 * purchased hosts, so random hosts still cost no per-host read. That page is noindex: it repeats
 * the record pages and is thin on its own.
 */

const LOADERS = {
  board: getSellerBoardCached,
  detail: getSellerDetailCached,
  purchasedHosts: getPurchasedHostsCached,
  otherChains: getSellerOtherChainsCached,
};

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ host: string }>; searchParams: Promise<{ page?: string }> };

async function sellerIndexGateForHost(host: string): Promise<boolean> {
  // Decorative: I4 index gate for structured data and noindex.
  const allowed = await readDecoration(() => getIndexableSellerHostsCached(), [] as string[]);
  return allowed.includes(host);
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { host: raw } = await params;
  const host = parseSellerHostParam(raw);
  if (!host) notFound();
  // Base の一覧に居ない host は簡易頁（か 404）。一覧はキャッシュ済みなので読み直しは安い。
  // 読めなければ従来の表題に倒す（頁本体が読み取り失敗を出す）。
  const onBoard = await getSellerBoardCached()
    .then((b) => b.sellers.some((x) => x.host === host))
    .catch(() => true);
  if (!onBoard) {
    // Base の一覧と重複し、記録頁へ案内するだけの薄い頁なので noindex（2026-09-29）。
    const title = sellerOtherChainsTitle(host);
    const description = `Listings of ${host} that vet402 bought over x402, each linked to its record page.`;
    const signal = await loadSellerOgSignal(host);
    // 共有カードの文（og:*・twitter:*）は OGP 画像と同じ判定。配達ありでなければ名前の入らない共通の文（2026-11-29 U12）。
    const thin = pageMetadata({
      title,
      description,
      path: `/sellers/${host}`,
      noindex: true,
      perRouteOgImage: true,
    });
    return applySellerShareMeta(thin, { host, latestCountedDelivered: signal.latestCountedDelivered, title, description });
  }
  // 2026-11-27 I4: index only when delivered in the last 30 days or the payee wallet claimed.
  const indexable = await sellerIndexGateForHost(host);
  // <title>（日付だけ）・h1（日付とチェーン）・description（チェーンだけ）は sellerLastBoughtHeadline の同じ1件から取る。detail が無くても extra の settled は渡す。
  const detailForTitleRead = await readRecord(() => getSellerDetailCached(host));
  if (isRecordsUnread(detailForTitleRead)) {
    const title = host;
    const description = sellerDescription(host, null);
    const signal = await loadSellerOgSignal(host);
    const meta = applySellerShareMeta(
      pageMetadata({ title, description, path: `/sellers/${host}`, noindex: !indexable, perRouteOgImage: true }),
      { host, latestCountedDelivered: signal.latestCountedDelivered, title, description },
    );
    return { ...meta, title: { absolute: sellerPageTitle(host, null) } };
  }
  const detailForTitle = detailForTitleRead;
  const otherMeta = await readDecoration(() => getSellerOtherChainsCached(host), null);
  const extraForMeta = otherMeta ? sellerNonBaseListings(otherMeta) : undefined;
  const boughtHeadForMeta = sellerLastBoughtHeadline(detailForTitle ?? { listings: [] }, extraForMeta);
  const title = sellerHeading(host, boughtHeadForMeta.at, boughtHeadForMeta.chain);
  const description = sellerDescription(host, boughtHeadForMeta.chain);
  const signal = await loadSellerOgSignal(host);
  // 共有カードの文（og:*・twitter:*）は OGP 画像と同じ判定。配達ありでなければ名前の入らない共通の文（2026-11-29 U12）。
  // <title>・meta description・本文は noindex の規則のまま変えない。
  const meta = applySellerShareMeta(
    pageMetadata({ title, description, path: `/sellers/${host}`, noindex: !indexable, perRouteOgImage: true }),
    { host, latestCountedDelivered: signal.latestCountedDelivered, title, description },
  );
  // 2026-09-28 SEO 監査: layout の template（"%s | vet402"）を通さず、長さを見て接尾辞を
  // 付けるかどうかを sellerPageTitle が決める。OG/Twitter の表題は素のまま（site_name が担う）。
  // 2026-12-08 SEO: <title> names the newest settled purchase date ("last bought"), not the newest attempt.
  // 2026-12-12: Base 以外のチェーンにだけある出品も頁に出すので、題の日付もその最新の settled を含める。
  return { ...meta, title: { absolute: sellerPageTitle(host, boughtHeadForMeta.at) } };
}

export default async function SellerPage({ params, searchParams }: Props) {
  const { host: raw } = await params;
  const host = parseSellerHostParam(raw);
  if (!host) notFound();
  let data: SellerPageData;
  try {
    data = await resolveSellerPage(host, LOADERS);
  } catch (error) {
    // notFound() は例外で抜けるので、そのまま投げ直す（読み取りの失敗とだけ区別する）。
    if (error && typeof error === "object" && "digest" in error) throw error;
    return <PublicRecordsFailedPage title={host} />;
  }
  if (data.kind === "none") notFound();
  // 2026-12-16: 段（402 と同じ読み取り）と、有効な枠の期限。読めないものは出さない。
  const planStatus = await readSellerPlanHostStatus(host, { buyable: false });
  const planLine = (lineHost: string, badge = false) => (
    // 本文の列（.sheet）に揃える（2026-12-16: main の左端にはみ出していた）。
    <div className="sheet py-0 max-sm:py-0">
      <SellerPlanLine host={lineHost} offer={planStatus?.offer ?? null} activeUntil={planStatus?.activeUntil ?? null} badge={badge} />
    </div>
  );
  // 30日の節が落ちても、頁の残りは出す。404 の host には問い合わせを走らせない。
  let lostSales: SellerLostSales | null = null;
  let lostSalesUnreadable = false;
  try {
    const lostRead = await getSellerLostSalesCached(host);
    lostSales = lostRead.ok && (lostRead.categories.length > 0 || lostRead.notCounted.length > 0) ? lostRead : null;
  } catch (error) {
    if (error && typeof error === "object" && "digest" in error) throw error;
    logServerErrorSafe("sellers.lost-sales", error);
    lostSalesUnreadable = true;
  }
  if (data.kind === "other_chains") {
    return (
      <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
        {planLine(data.other.host)}
        <SellerOtherChainsView other={data.other} lostSales={lostSales} lostSalesUnreadable={lostSalesUnreadable} />
        <DisputesSection host={data.other.host} />
        <RetestRequestsSection host={data.other.host} />
        <DeliveryProofLine host={data.other.host} listingUrl={null} />
        <TrackView event="seller_page_view" props={{ host, kind: "other_chains" }} />
      </main>
    );
  }
  const detail = data.detail;
  // 2026-12-12: Base の出品がある host でも、Base 以外のチェーンにだけある出品を頁に出す（読めなければ節を出さない）。
  // Decorative: Base-only hosts with purchases on other chains.
  const otherChains = await readDecoration(() => getSellerOtherChainsCached(detail.host), null);
  const nonBaseListings = otherChains ? sellerNonBaseListings(otherChains) : undefined;
  const lastBoughtHeadline = sellerLastBoughtHeadline(detail, nonBaseListings);
  const head = sellerHeadline(detail);
  const indexable = await sellerIndexGateForHost(detail.host);
  // Decorative: cross-link to the indexed reputation summary page.
  const reputationSummaryHref = await readDecoration(() => loadSellerPageReputationCrossLink(detail), null);
  const cardListingUrl = primaryListingUrl(detail);
  const { page: rawPage } = await searchParams;
  const page = Math.max(1, Math.trunc(Number(rawPage ?? "1")) || 1);
  const pageListingsRead = await readRecord(() => readSellerDetailListingsPageSlice(detail, page));
  if (isRecordsUnread(pageListingsRead)) {
    return (
      <PublicRecordsFailedPage
        title={sellerHeading(detail.host, lastBoughtHeadline.at, lastBoughtHeadline.chain)}
      />
    );
  }
  const pageListings = pageListingsRead;
  // 構造化データ: I4 で索引対象のときだけ ItemPage + Dataset + BreadcrumbList（2026-11-28）。
  // （CSP の nonce 付き・safeJsonLd で "<" を逃がす）。ホスト名は DB 由来なので関門を必ず通す。
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const path = sellerPath(detail.host);
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Sellers", path: "/sellers" },
    { name: detail.host, path },
  ]);
  const pageName = sellerHeading(detail.host, lastBoughtHeadline.at, lastBoughtHeadline.chain);
  const pageDescription = sellerDescription(detail.host, lastBoughtHeadline.chain);
  const structuredData = indexable
    ? [
        sellerItemPageJsonLd(detail, path, pageName, pageDescription, sellerDataModifiedAt(head.at, lastBoughtHeadline.at)),
        sellerPurchaseRecordDatasetJsonLd(detail, lastBoughtHeadline),
        breadcrumb,
      ]
    : [];
  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      {planLine(detail.host, true)}
      {structuredData.map((doc, i) => (
        <script
          key={i}
          type="application/ld+json"
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: safeJsonLd(doc) }}
        />
      ))}
      {/* 2026-09-29 第4巡: 帯は seller の側（確定）の行がある頁だけ。該当の行には同じ語（UNDER_RECHECK）の印が付く。
          2026-10-21 A-16: 見直しに期限は無い（コードに日付が無い）。期限を作らず、無いと書く。時期はカードごとの次の購入の目安だけ。 */}
      {detail.hasConfirmedSeller && (
        <p className="doc-note mx-auto mb-4 max-w-[70ch]">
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
        pageListings={pageListings}
        lastBoughtHeadline={lastBoughtHeadline}
        now={Date.parse(detail.fetchedAt)}
        revalidateSec={PUBLIC_READ_REVALIDATE}
        lostSales={lostSales}
        lostSalesUnreadable={lostSalesUnreadable}
        afterTitle={
          cardListingUrl ? (
            <div className="mx-auto mt-6 w-full max-w-[34rem]">
              <SellerVerdictCard host={detail.host} listingUrl={cardListingUrl} />
              {/* 2026-12-09: ためらわなくてよい理由へ1手 */}
              <p className="mt-3 text-[0.8125rem] text-brand-lift">
                One bad call is not a BLOCK, and receipts can be checked without vet402.{" "}
                <Link href="/how-verdicts-work#hvw-rely" className="underline">
                  Why you can rely on it
                </Link>
              </p>
            </div>
          ) : null
        }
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
            <SellerNonBaseListingsSection host={detail.host} listings={nonBaseListings ?? []} />
            <SellerCalledVsDeliveredSection host={detail.host} />
            <SellerRefundSection host={detail.host} />
            <SellerErc8004Section host={detail.host} />
            <DisputesSection host={detail.host} />
            <RetestRequestsSection host={detail.host} />
            <DeliveryProofLine host={detail.host} listingUrl={cardListingUrl} />
            <PriorityRetestLine host={detail.host} />
            <SellerHostBadgeSection host={detail.host} />
            <SellerDeliveryCalendar detail={detail} />
          </>
        }
      />
      <TrackView event="seller_page_view" props={{ host }} />
    </main>
  );
}
