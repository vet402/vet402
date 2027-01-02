// ============================================================
// /sellers の頁だけが使う読み取りキャッシュ（Next の Data Cache）。
//
// 公開頁は CSP の nonce で毎回動的に描画される（cached-reads.ts の冒頭）ので、`revalidate` を頁に
// 書いても効かない。代わりに問い合わせの結果をここに載せる。窓は観測所の頁と同じ
// PUBLIC_READ_REVALIDATE 秒（1 つの値）。結果には DB を読んだ時刻（fetchedAt）が入っていて、
// 頁はその時刻を出す——キャッシュから返した値に「今」の時刻を付けない。
//
// API ルートからは使わない（tests/public-page-cache.test.ts）。
// 2026-09-29 第4巡: 返す形が変わった（ShownRow の証拠・SellerDetail の hasConfirmedSeller / sellerView）ので
// 鍵を v2 に上げた。配備の直後に古い形のキャッシュを新しい描画へ渡さない。
// 2026-09-29 第5巡: 行の事実に照合の確定時刻（verifiedAt）が増えたので v3 に。出品の判定 API の resource id を足した。
// 2026-10-21: 出品に otherChain（Base 以外の最新購入）を足したので detail は v4。
// 2026-10-21: otherChain に payloadNonEmpty を足したので detail は v5（空の本文を届いたに数えない）。
// 2026-10-21: 他チェーンは Base の件数に混ぜず、txHash を欄のリンクに使うので detail は v6。
// 2026-11-29: 大きな売り手向けに listings を Data Cache の上限以下に切り詰める（detail は v7）。
// 2026-12-25: last bought は cache に at と chain の組（lastBoughtChain）。鍵は v8。
// 2026-11-03: 一覧の totals に sellerRequestListings を足したので board は v4。
// ============================================================
import { cache } from "react";
import { unstable_cache } from "next/cache";
import { getDb } from "@/lib/db/client";
import { withReadBatching } from "@/lib/db/read-batch";
import { PUBLIC_READ_REVALIDATE } from "@/lib/observatory/public-read-revalidate";
import type { SellerBoard, SellerDetail, SellerOtherChains } from "./board";
import { readHostCalledVsDelivered, type HostCalledVsDelivered } from "./called-vs-delivered";
import { readPurchasedHosts, readSellerBoard, readSellerDetail, readSellerOtherChains } from "./reader";
import type { SellerLostSalesRead } from "./lost-sales";
import { readSellerLostSales } from "./lost-sales-read";
import { readSellerErc8004Binding, type SellerErc8004Binding } from "./erc8004-binding";
import { readSellerRefundStats } from "./refund-reader";
import type { RefundStats } from "./refunds";
import { SELLER_DETAIL_LISTINGS_PAGE_SIZE, trimSellerDetailForDataCache } from "./detail-cache";
import { readSellerDetailListingsSlice } from "./reader";
import type { SellerListing } from "./board";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export class SellersUnavailable extends Error {}

/**
 * generateMetadata・頁本体・節が同じ host の同じ読みを呼んでも、1 要求で 1 回にする（unstable_cache は同じ要求の中で束ねない）。
 * 描画の外では素通し。失敗も 1 要求の中で同じ答えになる。
 */
const oncePerRequest = <T>(read: (host: string) => Promise<T>) => cache((host: string) => withReadBatching(() => read(host)));

const readSellerBoardDataCache: () => Promise<SellerBoard> = unstable_cache(
  async () => {
    const db = getDb();
    if (!db) throw new SellersUnavailable("database not configured");
    return readSellerBoard(db);
  },
  ["sellers:board:v4"],
  { revalidate: PUBLIC_READ_REVALIDATE, tags: ["observatory"] },
);

/**
 * 2026-12-08 監査 F（/sellers の初バイト）: 一覧は約 5,000 ホスト分の大きな 1 件で、unstable_cache は
 * 呼ぶたびに Data Cache を読みに行く（同じ要求の中でも束ねない・next/dist/server/web/spec-extension/
 * unstable-cache.js）。/sellers は generateMetadata と頁本体と getIndexableSellerHostsCached の中で
 * 同じ一覧を読むので、1 要求で同じ大きな 1 件を最大 3 回取り寄せていた。React の cache() で
 * 1 要求 1 回に束ねる（描画の外＝API ルート・sitemap では素通しで、今までどおり毎回読む）。
 */
export const getSellerBoardCached: () => Promise<SellerBoard> = cache(() => readSellerBoardDataCache());

export const getSellerDetailCached: (host: string) => Promise<SellerDetail | null> = oncePerRequest(
  unstable_cache(
    async (host: string) => {
      const db = getDb();
      if (!db) throw new SellersUnavailable("database not configured");
      const full = await readSellerDetail(db, host);
      if (!full) return null;
      const { buildSellerDetailCacheViewWithReputation } = await import("./seller-detail-cache-view");
      return trimSellerDetailForDataCache(full, buildSellerDetailCacheViewWithReputation(full));
    },
    ["sellers:detail:v8"],
    { revalidate: PUBLIC_READ_REVALIDATE, tags: ["observatory"] },
  ),
);

/**
 * Listings for one seller page when pagination goes past what the Data Cache holds.
 * Returns null when the cached detail holds the whole page (every untrimmed detail does).
 */
export async function readSellerDetailListingsPageSlice(
  detail: SellerDetail,
  page: number,
): Promise<SellerListing[] | null> {
  if (!detail.cacheView || detail.listings.length >= detail.cacheView.listingsTotal) return null;
  const total = detail.cacheView.listingsTotal;
  // Same clamp as sellerListingsOnPage: a page past the end shows the last page.
  const totalPages = Math.max(1, Math.ceil(total / SELLER_DETAIL_LISTINGS_PAGE_SIZE));
  const p = Math.min(Math.max(1, Math.trunc(page) || 1), totalPages);
  const offset = (p - 1) * SELLER_DETAIL_LISTINGS_PAGE_SIZE;
  if (offset + SELLER_DETAIL_LISTINGS_PAGE_SIZE <= detail.listings.length) return null;
  const db = getDb();
  if (!db) return null;
  const limit = SELLER_DETAIL_LISTINGS_PAGE_SIZE;
  return readSellerDetailListingsSlice(db, detail.host, offset, limit, detail.fetchedAt);
}

/** 購入行のある host の集合（Base の出品が無い売り手の頁の関門・1 本でキャッシュ）。 */
export const getPurchasedHostsCached: () => Promise<string[]> = unstable_cache(
  async () => {
    const db = getDb();
    if (!db) throw new SellersUnavailable("database not configured");
    return readPurchasedHosts(db);
  },
  ["sellers:purchased-hosts:v1"],
  { revalidate: PUBLIC_READ_REVALIDATE, tags: ["observatory"] },
);

export const getSellerCalledVsDeliveredCached: (host: string) => Promise<HostCalledVsDelivered | null> = oncePerRequest(
  unstable_cache(
    async (host: string) => {
      const db = getDb();
      if (!db) throw new SellersUnavailable("database not configured");
      return readHostCalledVsDelivered(db, host);
    },
    ["sellers:called-vs-delivered:v2"],
    { revalidate: PUBLIC_READ_REVALIDATE, tags: ["observatory"] },
  ),
);

export const getSellerLostSalesCached: (host: string) => Promise<SellerLostSalesRead> = oncePerRequest(
  unstable_cache(
    async (host: string) => {
      const db = getDb();
      if (!db) throw new SellersUnavailable("database not configured");
      return readSellerLostSales(db, host);
    },
    ["sellers:lost-sales:v2"],
    { revalidate: PUBLIC_READ_REVALIDATE, tags: ["observatory"] },
  ),
);

export const getSellerOtherChainsCached: (host: string) => Promise<SellerOtherChains | null> = oncePerRequest(
  unstable_cache(
    async (host: string) => {
      const db = getDb();
      if (!db) throw new SellersUnavailable("database not configured");
      return readSellerOtherChains(db, host);
    },
    ["sellers:other-chains:v4"],
    { revalidate: PUBLIC_READ_REVALIDATE, tags: ["observatory"] },
  ),
);

export const getSellerRefundStatsCached: (host: string) => Promise<RefundStats | null> = oncePerRequest(
  unstable_cache(
    async (host: string) => {
      const db = getDb();
      if (!db) throw new SellersUnavailable("database not configured");
      return readSellerRefundStats(db, { host });
    },
    ["sellers:refunds:v3"],
    { revalidate: PUBLIC_READ_REVALIDATE, tags: ["observatory"] },
  ),
);

class SellerErc8004Unavailable extends Error {
  constructor(readonly binding: SellerErc8004Binding) {
    super("seller erc8004 binding unavailable");
  }
}

const sellerErc8004BindingCached = oncePerRequest(
  unstable_cache(
    async (host: string): Promise<SellerErc8004Binding> => {
      const result = await readSellerErc8004Binding(host);
      if (result.status === "unavailable") throw new SellerErc8004Unavailable(result);
      return result;
    },
    ["sellers:erc8004-binding:v1"],
    { revalidate: PUBLIC_READ_REVALIDATE, tags: ["observatory", "erc8004"] },
  ),
);

/** Cached per host. Unavailable reads are not stored in the data cache. */
export async function getSellerErc8004BindingCached(host: string): Promise<SellerErc8004Binding> {
  try {
    return await sellerErc8004BindingCached(host);
  } catch (error) {
    if (error instanceof SellerErc8004Unavailable) return error.binding;
    logServerErrorSafe("sellers.erc8004-binding-cache", error);
    const readAt = new Date().toISOString();
    return { status: "unavailable", reason: "query_failed", readAt };
  }
}

/** /sellers/[host] の節が後で使う読みを、先に同時に始める。答えと失敗は、それぞれの節が同じ読みを待って受け取る。 */
export function startSellerPageReads(host: string, kind: "base" | "other_chains"): void {
  const reads: ((host: string) => Promise<unknown>)[] = [getSellerLostSalesCached];
  if (kind === "base") reads.push(getSellerOtherChainsCached, getSellerCalledVsDeliveredCached, getSellerRefundStatsCached, sellerErc8004BindingCached);
  for (const read of reads) read(host).catch(() => undefined);
}
