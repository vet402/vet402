import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { pageMetadata, breadcrumbJsonLd } from "@/lib/seo";
import { SELLERS_INDEX_OG_DESCRIPTION } from "@/lib/og/scored-route-og";
import { safeJsonLd } from "@/lib/util/json-ld";
import { boardAsOfDay, parseSellerSideFilter, searchSellers, sellerSearchRedirect, type SellerBoard } from "@/lib/sellers/board";
import { getPurchasedHostsCached, getSellerBoardCached } from "@/lib/sellers/cached";
import { getIndexableSellerHostsCached } from "@/lib/sellers/seller-index";
import { SellersIndexView, SellersNotice, sellerPath } from "@/components/site/sellers/SellersViews";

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
  const day = await getSellerBoardCached()
    .then((b) => boardAsOfDay(b))
    .catch(() => null);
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
  const indexableHostsRead = getIndexableSellerHostsCached().catch(() => [] as string[]);
  const params = await searchParams;
  let board: SellerBoard | null = null;
  try {
    board = await getSellerBoardCached();
  } catch {
    board = null;
  }
  if (!board) {
    return (
      <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
        <SellersNotice title="Sellers on Base">Reading the ledger failed. Please reload in a minute.</SellersNotice>
      </main>
    );
  }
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
