// ============================================================
// 測定済み endpoint 頁の sitemap（2026-09-05 SEO）。
//
// WHY: 出典として引かれることが配布 KPI（外部からの引用・現在 0 件）で、
// 引かれる対象は集計頁だけでなく 1 件ごとの証拠頁 /observatory/e/{id} でもある。
// その頁は robots で許可され、自己参照 canonical を持ち、存在しない id には
// 本物の 404 を返すのに、sitemap に 1 件も載っていなかった（本番実測
// 2026-09-05: /sitemap.xml は 24 URL、endpoint 頁は 0 件）。
//
// src/app/sitemap.ts がこれを列挙しない判断は「無限に生成できるから」だった。
// ここはその懸念が当たらない部分集合だけを出す —— カタログに現在も掲載され、
// 公開判定が pass で、直近 7 日に実測がある endpoint（getSitemapEndpoints）。
// 3 条件とも我々の測定結果で決まるので、URL 数は測定した数を超えない。
//
// /sitemap.xml と 2 本立てにして、robots.txt が両方を指す（sitemap index を
// 名乗るより、robots に 2 行書く方が実装も検証も単純で、対応も広い）。
// lastmod は最後に測った時刻そのもの —— デプロイ日ではない。
//
// 2026-09-29 敵対的監査 5 周目: 届かなかった L1 の購入行（vet402 の側・not sorted を含む）を持つ出品の記録頁は
// noindex（売り手頁の noindex を外すまで）なので、ここにも載せない（noindex の頁を sitemap で配らない）。条件は
// 記録頁と同じ（src/lib/sellers/board.ts の RecordSides.undelivered・reader.ts の readEndpointsWithUndeliveredL1）。
// その集合が読めなければ 503（全部を載せ直さない・空の urlset を 200 で返さない）。
// 2026-09-29 第6巡（弁護士の条件 2）: 記録頁は最新の公開 L0 判定が pass でなければ noindex（board.ts の recordPageNoindex）。
// ここは getSitemapEndpoints が「最新のプローブが pass」の出品だけを返す（publishedVerdict の pass と同じ: 最新が pass）ので、
// fail・unverified・未プローブの頁は元から載らない（tests/sellers-r6.test.ts が SQL の条件を固定する）。
// ============================================================
import { getSitemapEndpoints, SITEMAP_ENDPOINT_LIMIT } from "@/lib/observatory/reader";
import { getDb } from "@/lib/db/client";
import {
  readEndpointsWithUndeliveredL1,
  readEndpointsWithDeliveredL1,
  readEndpointsWithRepeatDeliveredL1,
} from "@/lib/sellers/reader";
import { RECORD_INDEX_DELIVERED_WITHIN_DAYS, RECORD_SITEMAP_MIN_DELIVERIES } from "@/lib/sellers/board";
import { SITE_URL } from "@/lib/site-url";

export const dynamic = "force-dynamic";

export async function GET() {
  // 2026-11-29: narrow to endpoints with an L1 purchase before the limit, so the limit counts candidates
  // for this sitemap and not every pass-probed endpoint (the delivered filter below stays as it was).
  const measured = await getSitemapEndpoints({ withL1Purchase: true });
  let undelivered: Set<string>;
  let delivered: Set<string>;
  let repeated: Set<string>;
  try {
    const db = getDb();
    undelivered = db ? await readEndpointsWithUndeliveredL1(db) : new Set();
    // 2026-12-08 監査 r2 C: 記録頁の index と同じく、直近 RECORD_INDEX_DELIVERED_WITHIN_DAYS 日に届いた出品だけ。
    delivered = db ? await readEndpointsWithDeliveredL1(db, RECORD_INDEX_DELIVERED_WITHIN_DAYS) : new Set();
    repeated = db ? await readEndpointsWithRepeatDeliveredL1(db, RECORD_SITEMAP_MIN_DELIVERIES) : new Set();
  } catch {
    return new Response("sitemap temporarily unavailable\n", { status: 503, headers: { "Retry-After": "600" } });
  }
  // 2026-11-12 SEO: L1 で届いた購入がある出品だけ（L0 のプローブだけの頁は 2 万件を超え、薄い頁にクロールを使わせる）。
  // 届かなかった行のある出品は従来どおり外す（記録頁が noindex）。
  const indexable = measured.filter((e) => delivered.has(e.id) && !undelivered.has(e.id));
  // 2026-12-30: 公開の届いた購入が 1 回だけの記録頁は載せない（頁は残り、noindex にもしない）。
  const endpoints = indexable.filter((e) => repeated.has(e.id));
  const urls = endpoints
    .map(
      (e) =>
        `  <url>\n    <loc>${SITE_URL}/observatory/e/${e.id}</loc>\n    <lastmod>${e.lastMeasuredAt.toISOString()}</lastmod>\n    <changefreq>daily</changefreq>\n    <priority>0.4</priority>\n  </url>`,
    )
    .join("\n");
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;

  return new Response(body, {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      // 一覧の中身は日次 cron でしか動かない。クローラが1日に何度も引いても
      // DB を何度も叩かせない。
      "Cache-Control": "public, max-age=3600",
      // 上限で切れたかどうかを黙らせない（規格上限は 50,000）。
      "x-vet402-rows": String(endpoints.length),
      // 上限は測定済みの読み（getSitemapEndpoints）に掛かるので、切れたかどうかも外す前の件数で見る。
      "x-vet402-truncated": String(measured.length >= SITEMAP_ENDPOINT_LIMIT),
      "x-vet402-noindex-excluded": String(measured.length - indexable.length),
      // index できるが、公開の届いた購入が 1 回だけなので載せなかった頁の数。
      "x-vet402-thin-excluded": String(indexable.length - endpoints.length),
    },
  });
}
