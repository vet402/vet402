import type { MetadataRoute } from "next";
import { getAllPosts } from "@/lib/blog";
import { GUIDE_CHAINS } from "@/components/site/x402-guides";
import { CREDENTIALS } from "@/lib/about/credentials";
import {
  LEGAL_NOTICE_LAST_MODIFIED,
  LEGAL_PRIVACY_LAST_MODIFIED,
  LEGAL_TERMS_PRIVACY_LAST_MODIFIED,
} from "@/lib/legal/document-dates";
import { deliveryResultsPeriod } from "@/lib/delivery/delivery-results-window";
import { fetchLeaderboard } from "@/lib/db/leaderboard";
import { getObservatoryStatsCached } from "@/lib/observatory/cached-reads";
import { SITE_URL } from "@/lib/site-url";
import { OPERATOR_IS_REGISTERED, OPERATOR_REGISTERED_FACTS } from "@/lib/operator";
import { solanaReportSitemapRows } from "@/lib/reports/solana-delivery-report";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { X402_ERRORS, x402ErrorPath } from "@/lib/x402-errors/catalog";
import sitemapLastmodByFile from "./sitemap-lastmod.json";

// 2026-11-27 I4: without this the sitemap was rendered once at build and kept until the next deploy
// (production showed last-modified = build time). The /sellers/{host} and /x402/sellers/{host} entries
// follow the I4 gate, so a host that stops qualifying must leave sitemap.xml without waiting for a deploy.
// Same hour as /sitemap-sellers.xml (Cache-Control max-age=3600).
export const revalidate = 3600;

function sitemapDay(iso: string | undefined, fallback: string): string {
  if (iso && /^\d{4}-\d{2}-\d{2}/.test(iso)) return iso.slice(0, 10);
  return fallback;
}

/** Last commit day of the page file (`scripts/sitemap-lastmod.ts`). Not deploy time, not `new Date()`. */
function pageLastMod(file: string, fallback: string): string {
  const day = sitemapLastmodByFile[file as keyof typeof sitemapLastmodByFile];
  if (typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day)) return day;
  return fallback;
}

/** Pages whose lastmod follows live data (not read time, not deploy date). */
async function dataBackedLastMods(): Promise<Record<string, string>> {
  const mods: Record<string, string> = {};

  // 2026-11-26 点検: reputationSitemapEntries と同じく待ち時間の上限を付ける。取れなければ SITE_REVISION のまま。
  let timer: ReturnType<typeof setTimeout> | undefined;
  const leaderboard = await Promise.race([
    fetchLeaderboard(500),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("leaderboard sitemap read timeout")), REPUTATION_SITEMAP_READ_MS);
    }),
  ])
    .catch(() => [] as Awaited<ReturnType<typeof fetchLeaderboard>>)
    .finally(() => {
      if (timer) clearTimeout(timer);
    });
  if (leaderboard.length > 0) {
    const latest = leaderboard.reduce(
      (max, row) => (row.scoredAt > max ? row.scoredAt : max),
      leaderboard[0]!.scoredAt,
    );
    mods["/leaderboard"] = sitemapDay(latest, SITE_REVISION);
  }

  return mods;
}

// 静的頁の lastmod は pageLastMod（その page ファイルの最終コミット日）。
// `new Date()` はデプロイのたびに全頁を「今日更新」に見せるので使わない。
// 下の REV_* は、生成 JSON にそのファイルが無いときの控え。
// 台帳・法律文書の日付・ブログの updatedAt は、それぞれの実日付のまま。
const SITE_REVISION = "2026-08-15";

// 2026-09-05 SEO/AEO 改修で実際に本文が変わった頁だけ、その日付を持つ。
// SITE_REVISION を丸ごと上げると /legal/* まで「今日更新」に化ける
// （それがまさに `new Date()` を使わない理由なので、同じ嘘を定数でやらない）。
const REV_2026_09_05 = "2026-09-05";

// 2026-10-26 SEO/GEO: 本文・表題・回答頁を足した頁だけ。legal / ethonline / rwa / tokyo は上げない。
const REV_2026_10_26 = "2026-10-26";

// 2026-10-31 SEO/AEO: / (a dated sentence) and /docs/api (the opening answer, the key-prefix sentence).
const REV_2026_10_31 = "2026-10-31";

// 2026-11-08: the front page was rewritten (commit cd478c41).
const REV_2026_11_08 = "2026-11-08";

// 2026-11-10: /x402 pillar page with live observatory numbers.
const REV_2026_11_10 = "2026-11-10";
/** 2026-11-12: /x402/refunds（返金の答えの頁）を足した。 */
const REV_2026_11_12 = "2026-11-12";

/** 2026-11-16: /pricing、/x402/ways-to-check-a-seller、/x402/sellers/* 評判ページ。 */
const REV_2026_11_16 = "2026-11-16";

/** 2026-11-24: /erc-8004 pillar and /x402/glossary (SEO/AEO/LLMO proposal). */
const REV_2026_11_24 = "2026-11-24";

/** 2026-11-28: AEO pages seller-reputation-api, trust-score, chains hub title, refunds ledger read. */
const REV_2026_11_28 = "2026-11-28";

/** 2026-11-29: /x402/agent-payment-safety (AI citation check, the one question with no answer page). */
const REV_2026_11_29 = "2026-11-29";
/** 2026-11-30: /wallets, /how-verdicts-work, /security and /stats. */
const REV_2026_11_30 = "2026-11-30";

async function coreStaticSitemap(): Promise<MetadataRoute.Sitemap> {
  const dataMods = await dataBackedLastMods();
  const stats = await getObservatoryStatsCached().catch(() => null);
  const ledgerDay = stats?.readAt ? sitemapDay(stats.readAt, REV_2026_10_26) : REV_2026_10_26;
  const last = (path: string, fallback: string) => dataMods[path] ?? fallback;

  const staticRoutes: MetadataRoute.Sitemap = [
    { url: `${SITE_URL}/`, lastModified: pageLastMod("src/app/page.tsx", REV_2026_11_16), changeFrequency: "weekly", priority: 1 },
    { url: `${SITE_URL}/ja`, lastModified: pageLastMod("src/app/ja/page.tsx", "2026-12-03"), changeFrequency: "weekly", priority: 0.7 },
    // /memo is the long document the front page used to be, linked from /, indexable with a self canonical.
    { url: `${SITE_URL}/memo`, lastModified: pageLastMod("src/app/memo/page.tsx", REV_2026_11_08), changeFrequency: "monthly", priority: 0.6 },
    { url: `${SITE_URL}/docs/api`, lastModified: pageLastMod("src/app/docs/api/page.tsx", "2026-12-09"), changeFrequency: "monthly", priority: 0.9 },
    { url: `${SITE_URL}/docs/mcp`, lastModified: pageLastMod("src/app/docs/mcp/page.tsx", "2026-12-09"), changeFrequency: "monthly", priority: 0.9 },
    { url: `${SITE_URL}/docs/receipts`, lastModified: pageLastMod("src/app/docs/receipts/page.tsx", "2026-12-09"), changeFrequency: "monthly", priority: 0.7 },
    { url: `${SITE_URL}/docs/safe-pay`, lastModified: pageLastMod("src/app/docs/safe-pay/page.tsx", "2026-12-06"), changeFrequency: "monthly", priority: 0.7 },
    { url: `${SITE_URL}/docs/langchain`, lastModified: pageLastMod("src/app/docs/langchain/page.tsx", "2026-12-30"), changeFrequency: "monthly", priority: 0.7 },
    { url: `${SITE_URL}/docs/bazaar`, lastModified: pageLastMod("src/app/docs/bazaar/page.tsx", "2026-12-31"), changeFrequency: "monthly", priority: 0.7 },
    { url: `${SITE_URL}/docs/wallet`, lastModified: pageLastMod("src/app/docs/wallet/page.tsx", "2026-12-30"), changeFrequency: "monthly", priority: 0.8 },
    { url: `${SITE_URL}/docs/get-found`, lastModified: pageLastMod("src/app/docs/get-found/page.tsx", "2026-12-30"), changeFrequency: "monthly", priority: 0.8 },
    { url: `${SITE_URL}/docs/after-payment`, lastModified: pageLastMod("src/app/docs/after-payment/page.tsx", "2026-12-11"), changeFrequency: "monthly", priority: 0.7 },
    // 2026-12-28: 失敗の辞典。1 頁 1 エラー文（正典は src/lib/x402-errors/catalog.ts）。
    { url: `${SITE_URL}/errors`, lastModified: pageLastMod("src/app/errors/page.tsx", "2026-12-28"), changeFrequency: "monthly", priority: 0.8 },
    { url: `${SITE_URL}/errors/x402-keeps-returning-402-after-payment`, lastModified: pageLastMod("src/app/errors/x402-keeps-returning-402-after-payment/page.tsx", "2026-12-28"), changeFrequency: "monthly", priority: 0.8 },
    ...X402_ERRORS.map((e) => ({
      url: `${SITE_URL}${x402ErrorPath(e.slug)}`,
      lastModified: pageLastMod("src/app/errors/[slug]/page.tsx", "2026-12-28"),
      changeFrequency: "monthly" as const,
      priority: 0.8,
    })),
    { url: `${SITE_URL}/docs/catalogs`, lastModified: pageLastMod("src/app/docs/catalogs/page.tsx", "2026-12-16"), changeFrequency: "monthly", priority: 0.7 },
    { url: `${SITE_URL}/connect`, lastModified: pageLastMod("src/app/connect/page.tsx", "2026-11-08"), changeFrequency: "monthly", priority: 0.9 },
    { url: `${SITE_URL}/for/agent-developers`, lastModified: pageLastMod("src/app/for/agent-developers/page.tsx", REV_2026_11_29), changeFrequency: "monthly", priority: 0.85 },
    { url: `${SITE_URL}/for/wallets`, lastModified: pageLastMod("src/app/for/wallets/page.tsx", REV_2026_11_29), changeFrequency: "monthly", priority: 0.85 },
    { url: `${SITE_URL}/for/operators`, lastModified: pageLastMod("src/app/for/operators/page.tsx", REV_2026_11_29), changeFrequency: "monthly", priority: 0.85 },
    { url: `${SITE_URL}/trust`, lastModified: pageLastMod("src/app/trust/page.tsx", REV_2026_11_29), changeFrequency: "monthly", priority: 0.75 },
    { url: `${SITE_URL}/wallets`, lastModified: pageLastMod("src/app/wallets/page.tsx", REV_2026_11_30), changeFrequency: "weekly", priority: 0.6 },
    { url: `${SITE_URL}/stats`, lastModified: pageLastMod("src/app/stats/page.tsx", REV_2026_11_30), changeFrequency: "daily", priority: 0.6 },
    { url: `${SITE_URL}/accuracy`, lastModified: pageLastMod("src/app/accuracy/page.tsx", REV_2026_09_05), changeFrequency: "weekly", priority: 0.8 },
    { url: `${SITE_URL}/leaderboard`, lastModified: last("/leaderboard", SITE_REVISION), changeFrequency: "daily", priority: 0.7 },
    { url: `${SITE_URL}/status`, lastModified: pageLastMod("src/app/status/page.tsx", SITE_REVISION), changeFrequency: "daily", priority: 0.6 },
    // 2026-08-15: 観測所（L0/L1/L2）は本番稼働中だが sitemap から漏れていた。
    // 動的な /observatory/e/:id は /payee/:address と同じ理由（無限に生成できる）
    // で列挙しない — 各頁は自己参照 canonical を持ち、robots も許可済み。
    { url: `${SITE_URL}/observatory`, lastModified: pageLastMod("src/app/observatory/page.tsx", REV_2026_11_30), changeFrequency: "daily", priority: 0.8 },
    {
      url: `${SITE_URL}/observatory/state`,
      lastModified: pageLastMod("src/app/observatory/state/page.tsx", REV_2026_10_26),
      changeFrequency: "daily",
      priority: 0.7,
    },
    {
      url: `${SITE_URL}/observatory/glossary`,
      lastModified: pageLastMod("src/app/observatory/glossary/page.tsx", REV_2026_11_29),
      changeFrequency: "weekly",
      priority: 0.65,
    },
    {
      url: `${SITE_URL}/observatory/methodology`,
      lastModified: pageLastMod("src/app/observatory/methodology/page.tsx", "2026-12-09"),
      changeFrequency: "monthly",
      priority: 0.6,
    },
    {
      url: `${SITE_URL}/observatory/erc8004`,
      lastModified: pageLastMod("src/app/observatory/erc8004/page.tsx", REV_2026_10_26),
      changeFrequency: "daily",
      priority: 0.7,
    },
    // 2026-08-13 UX監査R1 [C5]: /payee は LP の主 CTA（"Verify a payee now"）の
    // 行き先で、鍵もアカウントも要らない唯一の公開デモなのに sitemap に
    // 載っていなかった。個々の /payee/:address は無限に生成できるので
    // 列挙しない（robots は許可済み・各頁は自己参照 canonical を持つ）が、
    // 入口だけは必ず載せる。
    { url: `${SITE_URL}/payee`, lastModified: pageLastMod("src/app/payee/page.tsx", SITE_REVISION), changeFrequency: "monthly", priority: 0.9 },
    // [C8] 訂正ログ。件数が0でも索引に載せる — 「公開している」ことが
    // この頁の内容そのものなので。
    { url: `${SITE_URL}/corrections`, lastModified: pageLastMod("src/app/corrections/page.tsx", SITE_REVISION), changeFrequency: "weekly", priority: 0.5 },
    // 2026-08-14: operator-log は公開頁（200）で robots も許可済みだが sitemap に
    // 抜けていた。corrections と同じ「公開していること自体が内容」の帳簿。
    { url: `${SITE_URL}/operator-log`, lastModified: pageLastMod("src/app/operator-log/page.tsx", SITE_REVISION), changeFrequency: "weekly", priority: 0.5 },
    // 2026-09-28: 売り手がドメインで自分の購入結果を探す入口。2026-09-29 敵対的監査で帰属の誤りが見つかり、
    // /sellers と /sellers/fix-first は noindex の入口のまま。index 対象の /sellers/:host は
    // sellerIndexSitemapEntries() が I4 の条件で毎回読み直して足す（2026-11-27）。
    // 2026-09-28: RWA の公開頁。
    { url: `${SITE_URL}/rwa`, lastModified: pageLastMod("src/app/rwa/page.tsx", "2026-09-28"), changeFrequency: "weekly", priority: 0.6 },
    { url: `${SITE_URL}/faq`, lastModified: pageLastMod("src/app/faq/page.tsx", REV_2026_10_26), changeFrequency: "monthly", priority: 0.7 },
    { url: `${SITE_URL}/x402`, lastModified: pageLastMod("src/app/x402/page.tsx", REV_2026_11_10), changeFrequency: "daily", priority: 0.9 },
    {
      url: `${SITE_URL}/x402/report/2026-11`,
      lastModified: pageLastMod("src/app/x402/report/2026-11/page.tsx", REV_2026_11_10),
      changeFrequency: "yearly",
      priority: 0.7,
    },
    // 2026-11-30: Solana monthly delivery reports. Only data files with status "final" are listed (a draft is noindex).
    ...solanaReportSitemapRows(),
    { url: `${SITE_URL}/x402/stablecoin-payments`, lastModified: pageLastMod("src/app/x402/stablecoin-payments/page.tsx", REV_2026_10_26), changeFrequency: "monthly", priority: 0.8 },
    { url: `${SITE_URL}/x402/check-a-seller`, lastModified: pageLastMod("src/app/x402/check-a-seller/page.tsx", REV_2026_11_30), changeFrequency: "monthly", priority: 0.8 },
    { url: `${SITE_URL}/x402/seller-reputation-api`, lastModified: pageLastMod("src/app/x402/seller-reputation-api/page.tsx", REV_2026_11_30), changeFrequency: "monthly", priority: 0.85 },
    { url: `${SITE_URL}/x402/trust-score`, lastModified: pageLastMod("src/app/x402/trust-score/page.tsx", REV_2026_11_29), changeFrequency: "monthly", priority: 0.85 },
    { url: `${SITE_URL}/x402/agent-payment-safety`, lastModified: pageLastMod("src/app/x402/agent-payment-safety/page.tsx", REV_2026_11_30), changeFrequency: "monthly", priority: 0.8 },
    {
      url: `${SITE_URL}/x402/x402-payment-timed-out-retry`,
      lastModified: pageLastMod("src/app/x402/x402-payment-timed-out-retry/page.tsx", "2026-12-30"),
      changeFrequency: "monthly",
      priority: 0.8,
    },
    { url: `${SITE_URL}/x402/refunds`, lastModified: ledgerDay, changeFrequency: "monthly", priority: 0.8 },
    { url: `${SITE_URL}/x402/glossary`, lastModified: pageLastMod("src/app/x402/glossary/page.tsx", REV_2026_11_24), changeFrequency: "monthly", priority: 0.7 },
    // 2026-11-27 F9: Integrity Terms と失敗の帰属の一覧。
    { url: `${SITE_URL}/integrity`, lastModified: pageLastMod("src/app/integrity/page.tsx", "2026-11-27"), changeFrequency: "monthly", priority: 0.6 },
    { url: `${SITE_URL}/reliability`, lastModified: pageLastMod("src/app/reliability/page.tsx", "2026-11-30"), changeFrequency: "daily", priority: 0.7 },
    { url: `${SITE_URL}/track-record`, lastModified: ledgerDay, changeFrequency: "daily", priority: 0.8 },
    { url: `${SITE_URL}/delivery/results`, lastModified: deliveryResultsPeriod().periodEnd.slice(0, 10), changeFrequency: "weekly", priority: 0.8 },
    { url: `${SITE_URL}/how-verdicts-work`, lastModified: pageLastMod("src/app/how-verdicts-work/page.tsx", "2026-12-09"), changeFrequency: "monthly", priority: 0.7 },
    { url: `${SITE_URL}/security`, lastModified: pageLastMod("src/app/security/page.tsx", REV_2026_11_30), changeFrequency: "monthly", priority: 0.6 },
    { url: `${SITE_URL}/erc-8004`, lastModified: pageLastMod("src/app/erc-8004/page.tsx", REV_2026_11_30), changeFrequency: "daily", priority: 0.9 },
    { url: `${SITE_URL}/x402/ways-to-check-a-seller`, lastModified: pageLastMod("src/app/x402/ways-to-check-a-seller/page.tsx", REV_2026_11_16), changeFrequency: "monthly", priority: 0.8 },
    { url: `${SITE_URL}/pricing`, lastModified: pageLastMod("src/app/pricing/page.tsx", REV_2026_11_16), changeFrequency: "monthly", priority: 0.8 },
    { url: `${SITE_URL}/sellers/plan`, lastModified: pageLastMod("src/app/sellers/plan/page.tsx", "2026-12-09"), changeFrequency: "monthly", priority: 0.5 },
    { url: `${SITE_URL}/data/risk`, lastModified: pageLastMod("src/app/data/risk/page.tsx", "2026-12-03"), changeFrequency: "monthly", priority: 0.5 },
    { url: `${SITE_URL}/commitments`, lastModified: pageLastMod("src/app/commitments/page.tsx", "2026-12-01"), changeFrequency: "monthly", priority: 0.55 },
    // 2026-11-30 A-L2: まとめ役ティアの約束文書（スケジューラーの変更より先に公開）。衝突を避けて /pricing の隣に置く。
    { url: `${SITE_URL}/commitments/aggregator-tier`, lastModified: pageLastMod("src/app/commitments/aggregator-tier/page.tsx", "2026-11-30"), changeFrequency: "monthly", priority: 0.5 },
    { url: `${SITE_URL}/x402/chains`, lastModified: ledgerDay, changeFrequency: "weekly", priority: 0.8 },
    { url: `${SITE_URL}/x402/statistics`, lastModified: ledgerDay, changeFrequency: "daily", priority: 0.85 },
    // 2026-12-06: 掲載価格と 402 の価格のずれ（数字は頁を描くたびに DB から読む）。
    { url: `${SITE_URL}/x402/bazaar-price-drift`, lastModified: ledgerDay, changeFrequency: "weekly", priority: 0.8 },
    // 2026-12-06: 売り手からの申し立てと判定（一覧は seller-disputes.ts、判定の後の数は頁を描くたびに DB から読む）。
    { url: `${SITE_URL}/x402/seller-disputes`, lastModified: ledgerDay, changeFrequency: "weekly", priority: 0.7 },
    ...GUIDE_CHAINS.map((chain) => ({
      url: `${SITE_URL}/x402/chains/${chain.slug}`,
      lastModified: ledgerDay,
      changeFrequency: "weekly" as const,
      priority: 0.7,
    })),
    // 2026-09-02 敵対的監査: 公開・robots 許可・内部リンクありの 4 頁が sitemap に無かった。
    // /demo /live /partners は入れない —— 内部リンクが 0 本の孤立頁で、sitemap に載せると
    // 「サイトの一部」だと索引に言うことになる。導線を付けた時点で足す。
    { url: `${SITE_URL}/impact`, lastModified: pageLastMod("src/app/impact/page.tsx", REV_2026_10_26), changeFrequency: "weekly", priority: 0.6 },
    // 2026-12-07: 名前のある利用者の一覧（フッターの Use 列から辿れる）。
    { url: `${SITE_URL}/integrations`, lastModified: pageLastMod("src/app/integrations/page.tsx", "2026-12-07"), changeFrequency: "monthly", priority: 0.6 },
    { url: `${SITE_URL}/decisions`, lastModified: pageLastMod("src/app/decisions/page.tsx", "2026-09-02"), changeFrequency: "daily", priority: 0.6 },
    { url: `${SITE_URL}/operations`, lastModified: pageLastMod("src/app/operations/page.tsx", "2026-09-02"), changeFrequency: "weekly", priority: 0.5 },
    { url: `${SITE_URL}/playground`, lastModified: pageLastMod("src/app/playground/page.tsx", "2026-09-02"), changeFrequency: "monthly", priority: 0.6 },
    // 2026-09-09: /ethonline（ETHOnline 2026 の判定者向け頁）。同日朝の公開時は内部リンク 0 で
    // 上の規則どおり載せなかった。/ の doc-head から導線を付けたので、同じ規則で足す。
    { url: `${SITE_URL}/ethonline`, lastModified: pageLastMod("src/app/ethonline/page.tsx", "2026-09-09"), changeFrequency: "weekly", priority: 0.6 },
    { url: `${SITE_URL}/blog`, lastModified: pageLastMod("src/app/blog/page.tsx", REV_2026_10_26), changeFrequency: "weekly", priority: 0.8 },
    { url: `${SITE_URL}/updates`, lastModified: pageLastMod("src/app/updates/page.tsx", REV_2026_11_08), changeFrequency: "weekly", priority: 0.65 },
    // 2026-10-31: /blog/rss.xml was listed here. It is a feed, not a page (no description, canonical or OG),
    // so it left the page sitemap. Every page still links it as <link rel="alternate" type="application/rss+xml">
    // (pageMetadata) and the footer links it.
    { url: `${SITE_URL}/signup`, lastModified: pageLastMod("src/app/signup/page.tsx", SITE_REVISION), changeFrequency: "monthly", priority: 0.7 },
    {
      url: `${SITE_URL}/legal/terms`,
      lastModified: LEGAL_TERMS_PRIVACY_LAST_MODIFIED,
      changeFrequency: "yearly",
      priority: 0.3,
    },
    {
      url: `${SITE_URL}/legal/privacy`,
      lastModified: LEGAL_PRIVACY_LAST_MODIFIED,
      changeFrequency: "yearly",
      priority: 0.3,
    },
    {
      url: `${SITE_URL}/legal/notice`,
      lastModified: LEGAL_NOTICE_LAST_MODIFIED,
      changeFrequency: "yearly",
      priority: 0.3,
    },
    ...(OPERATOR_IS_REGISTERED
      ? [
          {
            url: `${SITE_URL}/ja/legal/notice`,
            lastModified: OPERATOR_REGISTERED_FACTS.registeredOn ?? LEGAL_NOTICE_LAST_MODIFIED,
            changeFrequency: "yearly" as const,
            priority: 0.3,
          },
        ]
      : []),
    { url: `${SITE_URL}/about`, lastModified: CREDENTIALS.revision, changeFrequency: "monthly", priority: 0.5 },
  ];

  const postRoutes: MetadataRoute.Sitemap = getAllPosts().map((post) => ({
    url: `${SITE_URL}/blog/${post.slug}`,
    lastModified: post.updatedAt,
    changeFrequency: "monthly",
    priority: 0.6,
  }));

  return [...staticRoutes, ...postRoutes];
}

const REPUTATION_SITEMAP_READ_MS = 5000;

async function reputationSitemapEntries(): Promise<MetadataRoute.Sitemap> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const { getReputationHostsCached } = await import("@/lib/sellers/reputation");
    const { getIndexableSellerHostsCached } = await import("@/lib/sellers/seller-index");
    const { getSellerBoardCached } = await import("@/lib/sellers/cached");
    const { reputationSitemapHosts } = await import("@/lib/sitemap/dynamic");
    // 2026-11-27 I4: /x402/sellers/{host} is noindex unless the host passes the I4 gate, so list only those.
    // If either read fails, list none (a sitemap must not point at noindex pages or name undelivered sellers).
    // 2026-12-08 SEO P1-4: hosts on the seller board have their canonical on /sellers/{host}, so they stay out.
    const [reputationHosts, indexable, board] = await Promise.race([
      Promise.all([getReputationHostsCached(), getIndexableSellerHostsCached(), getSellerBoardCached()]),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("reputation hosts read timeout")), REPUTATION_SITEMAP_READ_MS);
      }),
    ]);
    const hosts = reputationSitemapHosts(
      reputationHosts,
      indexable,
      board.sellers.map((s) => s.host),
    );
    return hosts.map((host) => ({
      url: `${SITE_URL}/x402/sellers/${encodeURIComponent(host)}`,
      lastModified: REV_2026_11_16,
      changeFrequency: "daily" as const,
      priority: 0.5,
    }));
  } catch (error) {
    logServerErrorSafe("sitemap.xml reputation entries", error);
    return [];
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** 2026-11-27 I4: /sellers/{host} for hosts that pass the index gate (re-read every sitemap build). */
async function sellerIndexSitemapEntries(): Promise<MetadataRoute.Sitemap> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const { getIndexableSellerHostsCached } = await import("@/lib/sellers/seller-index");
    const { getSellerBoardCached } = await import("@/lib/sellers/cached");
    const hosts = await Promise.race([
      getIndexableSellerHostsCached(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("seller index hosts read timeout")), REPUTATION_SITEMAP_READ_MS);
      }),
    ]);
    const board = await getSellerBoardCached().catch(() => null);
    const lastByHost = new Map(board?.sellers.map((s) => [s.host, s.lastAttemptAt]) ?? []);
    return hosts.map((host) => {
      const lastAttemptAt = lastByHost.get(host);
      const lastModified = lastAttemptAt ? sitemapDay(lastAttemptAt, REV_2026_11_27) : REV_2026_11_27;
      return {
        url: `${SITE_URL}/sellers/${encodeURIComponent(host)}`,
        lastModified,
        changeFrequency: "daily" as const,
        priority: 0.45,
      };
    });
  } catch (error) {
    logServerErrorSafe("sitemap.xml seller index entries", error);
    return [];
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

const REV_2026_11_27 = "2026-11-27";

/** /x402/chains/{slug}/sellers for lanes with at least one indexable host in the rolling window. */
async function chainSellerSitemapEntries(): Promise<MetadataRoute.Sitemap> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const { getChainSellerRosterCached } = await import("@/lib/sellers/chain-roster");
    const { rosterAsOfDay } = await import("@/lib/sellers/chain-roster");
    const { chainSellersPath } = await import("@/lib/sellers/chain-roster");
    const entries: MetadataRoute.Sitemap = [];
    await Promise.race([
      (async () => {
        for (const chain of GUIDE_CHAINS) {
          const roster = await getChainSellerRosterCached(chain.caip2).catch(() => null);
          if (!roster || roster.rows.length === 0) continue;
          const day = rosterAsOfDay(roster);
          entries.push({
            url: `${SITE_URL}${chainSellersPath(chain.slug)}`,
            lastModified: day ?? REV_2026_11_28,
            changeFrequency: "daily",
            priority: 0.55,
          });
        }
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("chain seller sitemap read timeout")), REPUTATION_SITEMAP_READ_MS);
      }),
    ]);
    return entries;
  } catch (error) {
    logServerErrorSafe("sitemap.xml chain seller entries", error);
    return [];
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** 2026-11-29: /reports and each frozen month, only once a month is frozen (unfrozen pages are noindex). */
async function frozenMonthSitemapEntries(): Promise<MetadataRoute.Sitemap> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const { getDb } = await import("@/lib/db/client");
    const { listFrozenMonthlyLedger } = await import("@/lib/observatory/monthly-freeze");
    const { frozenMonthSitemapRows } = await import("@/lib/reports/freeze-seo");
    const db = getDb();
    if (!db) return [];
    const frozen = await Promise.race([
      listFrozenMonthlyLedger(db),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("monthly freeze read timeout")), REPUTATION_SITEMAP_READ_MS);
      }),
    ]);
    return frozenMonthSitemapRows(frozen);
  } catch (error) {
    logServerErrorSafe("sitemap.xml monthly freeze entries", error);
    return [];
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

// 2026-11-29 SEO: production sitemap.xml (regenerated at runtime) carried none of the three data-backed
// sections below while /sitemap-sellers.xml, which reads the same index gate, listed its hosts. The sections
// used to run one after another, so one slow read (the reputation host list reads seller details one host at
// a time) used up the time of the reads after it. They now run side by side with their own time limit, and a
// section that comes back empty because its read failed says so in the server log.
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const [core, reputation, sellerIndex, chainSellers, frozenMonths] = await Promise.all([
    coreStaticSitemap(),
    reputationSitemapEntries(),
    sellerIndexSitemapEntries(),
    chainSellerSitemapEntries(),
    frozenMonthSitemapEntries(),
  ]);
  return [...core, ...reputation, ...sellerIndex, ...chainSellers, ...frozenMonths];
}
