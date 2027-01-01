import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site-url";

// AEO/LLMO: 回答エンジン・LLM のクローラを明示的に許可する（2026-08-14）。
// userAgent:"*" が既に全許可なので機能的には冗長だが、明示することで
// (1) 名指しで許可している意図が robots.txt を読む運用者・監査に伝わり、
// (2) 一部クローラが「自分の UA 名がある行」を優先評価する挙動に対して
// 曖昧さを残さない。学習用途を含め全面的に歓迎する（この製品は機械可読の
// 誠実さを売りにしており、機械に読まれることが目的そのもの）。
//
// 2026-12-28: 2 組に分けた。名前は各社の一次の文書で確かめた（docs/handoffs/changes/2026-12-28-agent-front-door.md に出典）。
//
// 人や AI の頼みで 1 回読む物。勧めている口（ON_DEMAND_READ_ALLOWS）も開ける。
export const ON_DEMAND_READERS = [
  "ChatGPT-User", // OpenAI（ユーザ操作）
  "Claude-User", // Anthropic（ユーザ操作）
  "Claude-Agent", // Anthropic が動かすブラウザ（ユーザ操作）
  "Claude-Web", // Anthropic（旧UA。今の文書には無い）
  "Perplexity-User", // Perplexity（ユーザ操作）
  "MistralAI-User", // Mistral（ユーザ操作）
  "DuckAssistBot", // DuckDuckGo（質問のたびに読む。学習に使わない）
  "Google-Agent", // Google（ユーザ操作）
  "meta-externalfetcher", // Meta（ユーザ操作）
  "Amzn-User", // Amazon（ユーザ操作）
] as const;

// 学習・索引のための一括の巡回。キャッシュ済みの読み取りだけを開け、1 回ごとに DB を読む口（check・find など）は閉じる（費用）。
export const BULK_CRAWLERS = [
  "GPTBot", // OpenAI 学習
  "ClaudeBot", // Anthropic 学習
  "anthropic-ai", // Anthropic（旧UA。今の文書には無い）
  "PerplexityBot", // Perplexity 索引
  "Google-Extended", // Gemini/Vertex 学習可否トグル
  "Google-CloudVertexBot", // Vertex / Gemini grounding
  "Applebot", // Apple 検索
  "Applebot-Extended", // Apple Intelligence 学習可否トグル
  "Bingbot", // Bing / Copilot 索引
  "CCBot", // Common Crawl（多くの LLM の素データ）
  "cohere-ai", // Cohere
  "MistralAI-Index", // Mistral 索引
  "MistralAI-Training", // Mistral 学習
  "YouBot", // You.com 索引
  "meta-externalagent", // Meta 学習・索引
  "meta-webindexer", // Meta AI 検索の索引
  "Amazonbot", // Amazon 学習・改善
  "Amzn-SearchBot", // Amazon 検索の索引
  "Bytespider", // ByteDance
  "OAI-SearchBot", // OpenAI 検索の索引
  "Claude-SearchBot", // Anthropic 検索の索引
  // 2026-12-28: 検索の索引。名指しが無いと `*` に入り、1 回ごとに DB を読む口まで巡回される。
  // `*` は開けたままにする: 名前の知られていない AI の道具は `*` に入り、閉じると勧めている口を呼べない。
  "Googlebot",
  "GoogleOther",
  "YandexBot",
  "Baiduspider",
  "PetalBot",
  "SeznamBot",
  "Sogou web spider",
  "DuckDuckBot",
  "Slurp",
] as const;

// 2026-10-09: 外部の観測所 probe402 は robots.txt を招待メールより優先して守る（2026-09-08 の依頼）。
// key なしで公開している台帳の読み取り口 2 つだけを名指しで開ける。/api/ のほかの口と /dashboard/ は閉じたまま。
// 最長一致の規則で Allow /api/v1/observatory/ が Disallow /api/ に勝つ。
const PROBE402_ALLOW = ["/", "/api/v1/observatory/", "/api/v1/census/"];

// 2026-10-26: 鍵なし・キャッシュ済みの読み取りだけを * と AI クローラに開ける。
// 最長一致で、この Allow が Disallow /api/ に勝つ。パスの前方一致で配下を開けない
// （/api/v1/observatory/ は endpoints・live・subscribe・watch まで開くので名指しにする）。
// state 900s、history と export.csv と delivery.csv 3600s、l0/export.csv 900s、accuracy 600s、census/summary 300s。
// いずれも s-maxage 付き。書き込み、鍵、個別 decision、売り手 CSV、/api/health は閉じたまま。
export const PUBLIC_READ_ALLOWS = [
  "/api/v1/observatory/state",
  "/api/v1/observatory/history",
  "/api/v1/observatory/export.csv",
  "/api/v1/observatory/delivery.csv",
  "/api/v1/observatory/delivery-feed",
  "/api/v1/observatory/l0/export.csv",
  "/api/v1/accuracy",
  "/api/v1/census/summary",
] as const;

/** 前方一致で配下まで開かないように、ちょうどの道（$）と問い合わせつき（?）だけを開ける（RFC 9309 2.2.3 の $ と *）。 */
const exact = (path: string) => [`${path}$`, `${path}?`];

/** キャッシュ済みの集計。一括の巡回にも開ける。 */
export const TRACK_RECORD_ALLOWS = exact("/api/v1/track-record");

/**
 * 鍵なしで 1 回ずつ読む口。`*` と ON_DEMAND_READERS にだけ開ける。どれも IP ごとの毎分の枠がある。
 * 2026-12-31: 売っている2つ（paid/check・paid/find）も開けた。閉じていると、robots を守る一覧や道具が 402 を読めず、買えない口として扱う。
 * 閉じたまま: check/batch（鍵が要る）、billing と rwa の支払い、after-pay/wallet（財布ごとの月の一覧）、書き込み、管理、health、dashboard。
 */
export const ON_DEMAND_READ_ALLOWS = [
  ...exact("/api/v1/check"),
  "/api/v1/check/presign$",
  ...exact("/api/v1/find"),
  ...exact("/api/v1/paid/check"),
  ...exact("/api/v1/paid/find"),
  ...exact("/api/v1/decision"),
  ...exact("/api/v1/resources/*/decision"),
  ...exact("/api/v1/diagnose"),
  ...exact("/api/v1/resolve"),
  ...TRACK_RECORD_ALLOWS,
  "/api/v1/after-pay$",
  "/api/v1/after-pay/refund-basis$",
  ...exact("/api/v1/receipts"),
  "/api/v1/receipts/",
  "/api/v1/evidence/",
  "/api/v1/delivery/",
  ...exact("/api/badge/listing"),
];

// 2026-11-29 cost: SEO backlink crawlers fetched /observatory/e/[id] about 138,000 times in 30 days
// (ahrefsbot, dataforseobot, seranking-backlinks in Vercel metrics), each render costing
// about 12 database queries. These crawlers keep every other page. Search engine crawlers (Google, Bing,
// Petal) and the AI crawlers above keep /observatory/e/ as before.
export const SEO_TOOL_CRAWLERS = [
  "AhrefsBot",
  "DataForSeoBot",
  "SERankingBacklinksBot",
  "SemrushBot",
  "MJ12bot",
  "DotBot",
  "BLEXBot",
  // 2026-12-22 cost: Barkrowler (Babbar, SEO), and MirendilBot, which alone made about 10,400 of the
  // 53,600 record page requests of 3 days.
  "Barkrowler",
  "MirendilBot",
] as const;
/** 1 回ごとに DB か RPC を読む文字の口。一括の巡回には閉じる。`*` は開けたまま（noindex は読めて初めて効く）。 */
export const SHORT_URL_DISALLOWS = ["/find/", "/tx/", "/inv/"] as const;
export const SEO_TOOL_DISALLOW_EXTRA = ["/observatory/e/"] as const;

export default function robots(): MetadataRoute.Robots {
  const disallow = ["/api/", "/dashboard/"];
  const allow = ["/", ...PUBLIC_READ_ALLOWS];
  const onDemand = [...allow, ...ON_DEMAND_READ_ALLOWS];
  const bulk = [...allow, ...TRACK_RECORD_ALLOWS];
  return {
    rules: [
      { userAgent: "*", allow: [...onDemand], disallow },
      ...ON_DEMAND_READERS.map((userAgent) => ({ userAgent, allow: [...onDemand], disallow })),
      ...BULK_CRAWLERS.map((userAgent) => ({ userAgent, allow: [...bulk], disallow: [...disallow, ...SHORT_URL_DISALLOWS] })),
      { userAgent: "probe402", allow: PROBE402_ALLOW, disallow },
      ...SEO_TOOL_CRAWLERS.map((userAgent) => ({ userAgent, allow: [...allow], disallow: [...disallow, ...SHORT_URL_DISALLOWS, ...SEO_TOOL_DISALLOW_EXTRA] })),
    ],
    // 2026-09-05 SEO: sitemap は 2 本。静的な公開頁（/sitemap.xml）と、
    // 測定済み endpoint 頁（/sitemap-observatory.xml — カタログに現在も掲載され、
    // 公開判定が pass で、直近 7 日に実測がある分だけ）。sitemap index を
    // 名乗らず robots に 2 行書くのは、実装も検証も単純で対応が広いから。
    // 2026-09-28: 3 本目。売り手の個別頁（/sitemap-sellers.xml — /sellers の一覧と同じ
    // データ源の全ホスト、lastmod は各売り手の最新の購入）。
    // 2026-09-29 敵対的監査: 売り手頁の「どちら側の失敗か」に誤りが見つかったため、直すまで
    // 売り手の sitemap を外す（/sitemap-sellers.xml 自体は残す。戻すときはここに足すだけ）。
    // 2026-11-16: sitemap-sellers は全部届いた売り手の評判頁50件だけになった（失敗のある売り手は noindex）ので戻す
    sitemap: [
      `${SITE_URL}/sitemap.xml`,
      `${SITE_URL}/sitemap-observatory.xml`,
      `${SITE_URL}/sitemap-sellers.xml`,
      // 2026-11-24: ERC-8004 agent record pages (settled purchases only).
      `${SITE_URL}/sitemap-erc8004.xml`,
      // 2026-11-29: chain seller rosters and reputation pages, rendered per request. In sitemap.xml
      // (prerendered) these sections came back empty after read timeouts at build.
      `${SITE_URL}/sitemap-chains.xml`,
      `${SITE_URL}/sitemap-reputation.xml`,
    ],
    host: SITE_URL,
  };
}
