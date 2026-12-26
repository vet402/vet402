import type { Metadata } from "next";
import Link from "next/link";
import TrackedLink from "@/components/site/TrackedLink";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { pageMetadata, breadcrumbJsonLd } from "@/lib/seo";
import { SELLERS_INDEX_OG_DESCRIPTION } from "@/lib/og/scored-route-og";
import { safeJsonLd } from "@/lib/util/json-ld";
import { boardAsOfDay, parseSellerSideFilter, searchSellers, sellerSearchRedirect, type SellerBoard } from "@/lib/sellers/board";
import { getPurchasedHostsCached, getSellerBoardCached } from "@/lib/sellers/cached";
import { getIndexableSellerHostsCached } from "@/lib/sellers/seller-index";
import { DISPUTE_NO_PURCHASE, SellersIndexView, SellersNotice, sellerPath } from "@/components/site/sellers/SellersViews";
import { PRIORITY_RETEST_PAUSED } from "@/lib/observatory/priority-retest-price";
import { ATTRIBUTION_REVIEW_NOTE, ATTRIBUTION_UNDER_REVIEW, SELLER_CONFIRM_DAYS } from "@/lib/sellers/fix-modes";
import { isRecordsUnread, readDecoration, readRecord } from "@/lib/public/records-read";
import { PublicRecordsFailedPage } from "@/components/site/PublicRecordsFailedPage";

/**
 * /sellers — a Base x402 seller finds its own purchase results by domain (2026-09-28).
 *
 * Read-only: the board comes from src/lib/sellers/cached.ts (Data Cache, PUBLIC_READ_REVALIDATE),
 * and the page prints the time the database was read. Search runs over the cached list, so a
 * search costs no query. Counts are never written into the page; they come from the ledger.
 */

export const dynamic = "force-dynamic";

// 2026-09-29 第2巡: 表題に「いつの結果か」の日付（最新の試行の UTC の日付・一覧のキャッシュから）。
export async function generateMetadata(): Promise<Metadata> {
  const dayRead = await readRecord(() => getSellerBoardCached().then((b) => boardAsOfDay(b)));
  const day = isRecordsUnread(dayRead) ? null : dayRead;
  return pageMetadata({
    title: day ? `Sellers on Base: purchase results as of ${day}` : "Sellers on Base: purchase results",
    description: SELLERS_INDEX_OG_DESCRIPTION,
    path: "/sellers",
    perRouteOgImage: true,
    // 2026-09-29 敵対的監査: 帰属（どちら側の失敗か）の見直しが済むまで、他社名の並ぶ頁を検索に出さない。
    noindex: true,
  });
}

export default async function SellersPage({ searchParams }: { searchParams: Promise<{ page?: string; q?: string; side?: string }> }) {
  // 2026-12-08 監査 F（初バイト）: 索引に出すホストの読みは一覧を待ってから始めていた（直列の取り寄せ 2 回）。
  // 一覧と同時に始める。失敗の扱いは今までどおり（一覧は通知の頁へ、索引は空の集合へ）。
  // Decorative: which hosts get SEO index extras on the listing.
  const indexableHostsRead = readDecoration(() => getIndexableSellerHostsCached(), [] as string[]);
  const params = await searchParams;
  const boardRead = await readRecord(() => getSellerBoardCached());
  if (isRecordsUnread(boardRead)) {
    return <PublicRecordsFailedPage title="Sellers on Base" />;
  }
  const board = boardRead;
  const q = typeof params.q === "string" ? params.q.slice(0, 300) : "";
  const search = q.trim() ? searchSellers(board.sellers, q) : null;
  let purchasedLookupFailed = false;
  if (search && search.matches.length === 0) {
    const purchased = search.exact
      ? ({ ok: true, hosts: [] } as const)
      : await getPurchasedHostsCached()
          .then((hosts) => ({ ok: true as const, hosts }))
          .catch(() => ({ ok: false as const }));
    const gate = sellerSearchRedirect(board.sellers, q, purchased);
    if (gate.host) redirect(sellerPath(gate.host));
    purchasedLookupFailed = gate.failed;
  }
  const page = Math.max(1, Math.trunc(Number(params.page ?? "1")) || 1);
  // 2026-09-29 第6巡: 区分の絞り込み（?side=seller|vet402|unsorted|delivered・知らない値は全部）。
  const side = parseSellerSideFilter(params.side);
  const indexableHosts = await indexableHostsRead;
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Sellers", path: "/sellers" },
  ]);
  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <script
        type="application/ld+json"
        nonce={nonce}
        suppressHydrationWarning
        dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }}
      />
      <section className="mx-auto mb-8 max-w-[70ch] space-y-3 border border-brand-deep px-4 py-4 text-[0.9375rem] text-brand">
        <h2 className="sec-head">Not bought yet</h2>
        <p className="doc-p">
          <strong>Not bought</strong> means vet402 did not sign a payment for that listing. It is not a purchase result.
          A seller can ask for a free re-measure. vet402 reads the request. When the listing answers with a payment
          request vet402 can pay, vet402 buys again with its own wallet and adds that purchase to the public record.
          Asking does not change how the verdict is read.
        </p>
        {PRIORITY_RETEST_PAUSED ? (
          <p className="doc-p font-semibold text-brand-deep">
            The one-off paid priority re-measure is paused and takes no payment. Free re-measure requests stay open, and
            the place ahead that comes with a seller plan is not affected.
          </p>
        ) : null}
        <p className="doc-p">
          <TrackedLink
            href="/sellers/plan#free-remeasure"
            event="seller_plan_click"
            props={{ target: "sellers_index" }}
            className="doc-link"
          >
            Ask for a free re-measure
          </TrackedLink>
        </p>
        <h2 className="sec-head">Whose side, and how to object</h2>
        <p className="doc-p">
          <strong>{ATTRIBUTION_UNDER_REVIEW}.</strong> {ATTRIBUTION_REVIEW_NOTE} A failed purchase stays not sorted until
          the row shows the failure was not on vet402&apos;s side and that seller-side failure has been seen at the
          listing on {SELLER_CONFIRM_DAYS} different UTC days. The review has no set date.
        </p>
        <p className="doc-p">
          To object, open the purchase record and use Dispute this record. One person reads it and replies. The record
          is not deleted. If it was wrong, the correction is published on{" "}
          <Link href="/corrections" className="doc-link">
            /corrections
          </Link>
          . {DISPUTE_NO_PURCHASE} An operator who controls the receiving address can also sign{" "}
          <code>POST /api/v1/observatory/disputes</code>. A later purchase comes from the regular schedule.
        </p>
      </section>
      <SellersIndexView
        board={board}
        page={page}
        q={q}
        search={search}
        side={side}
        purchasedLookupFailed={purchasedLookupFailed}
        indexableHosts={indexableHosts}
      />
    </main>
  );
}
