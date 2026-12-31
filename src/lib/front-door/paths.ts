// ============================================================
// 文字だけの版の置き場（2026-12-28）。proxy と next.config と route が同じ表を読む。
// 短い入口の正は /index.md の 1 つ。ほかの名前は同じ route へ書き換えるだけ。
//   /index.md       llmstxt.org「ファイル名の無い URL は index.md か index.html.md」
//   /index.html.md  同上
//   /AGENTS.md      エージェント向けの説明の名前として広く使われる（リポの習慣）。12/28 の実測で推測された名前
//   /skill.md       Mintlify が文書サイトの根に置く名前
// 入口: ENTRY_PATH、ENTRY_ALIASES、DOCS_MD_PAGES、PAGES_WITH_MD、markdownPathFor、frontDoorRewrites、frontDoorFallback。
// ============================================================
// next.config.ts もこのファイルを読む。そこでは @/ が使えないので、相対の道で書く。
import { ANSWER_PATHS } from "../answers/posts";
import { ACCEPTS_HTML_PATTERN } from "./accept";

export const ENTRY_PATH = "/index.md";
export const ENTRY_ALIASES = ["/index.html.md", "/AGENTS.md", "/skill.md"] as const;

/** /docs/<page>.md で読める頁。index は /docs.md。sdk・sdk-program・python・langchain-test・sellers は文字だけの頁で HTML 版は無い。 */
export const DOCS_MD_PAGES = ["index", "api", "mcp", "safe-pay", "receipts", "after-payment", "catalogs", "wallet", "get-found", "sdk", "sdk-program", "python", "langchain", "langchain-test", "bazaar", "sellers"] as const;
export type DocsMdPage = (typeof DOCS_MD_PAGES)[number];

/** Accept で選ばれた答えだと route に伝える印。付いていたら no-store で返す（同じ URL に HTML もあるため）。 */
export const NEGOTIATED_HEADER = "x-vet402-negotiated";

export const NOT_FOUND_TEXT_PATH = "/not-found/text";
export const NOT_FOUND_PAGE_PATH = "/not-found/page";

/**
 * 名指しの .md が在る、docs と / 以外の頁。同じ URL に HTML もあるので、選ばれた答えは MD_ROUTE_PREFIX の route が no-store で返す
 * （名指しの .md の route は組み立ての時に作られて共有のキャッシュに載るため、そこへは直に送らない）。
 */
export const PAGES_WITH_MD = [
  "/connect", "/delivery/results", "/erc-8004", "/errors", "/integrity", "/observatory/methodology", "/track-record", "/x402/agent-payment-safety", "/x402/check-a-seller",
  "/x402/glossary", "/x402/seller-reputation-api", "/x402/statistics", "/x402/trust-score",
  "/x402/x402-payment-timed-out-retry",
] as const;
export type PageWithMd = (typeof PAGES_WITH_MD)[number];
export const MD_ROUTE_PREFIX = "/md";
const ERROR_PAGE = /^\/errors\/[a-z0-9-]+$/;
const RECORD_PAGE = /^\/observatory\/e\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** 売り手の頁（ホスト名は点を含む。/sellers/plan などの固定の頁は当たらない）。 */
const SELLER_HOST_PAGE = /^\/sellers\/[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

/** 記録の頁の文字の道。名指しの /observatory/e/<id>.md は id の形を見ずに渡し、違う形は route が 404 を返す。 */
export function namedRecordMarkdownPath(pathname: string): string | null {
  const id = /^\/observatory\/e\/([^/]+)\.md$/.exec(pathname)?.[1];
  return id === undefined ? null : `${MD_ROUTE_PREFIX}/observatory/e/${id}`;
}

/** .md だけが在り、同じ住所の頁が無い物と、人のブラウザを送る頁。道具には .md と同じ文字を返す。 */
export const TEXT_ONLY_PAGES: Readonly<Record<string, string>> = { "/docs/sdk": "/docs/safe-pay", "/docs/sdk-program": "/docs/safe-pay", "/docs/python": "/docs/safe-pay", "/docs/langchain-test": "/docs/langchain", "/docs/sellers": "/sellers" };

/**
 * 文字だけの版が無い公開の頁。`<頁>.md` には、同じ住所から .md を取れば頁が開くと案内する（src/proxy.ts）。
 * tests/ai-entry-1228.test.ts が src/app の頁を全部数え、どの頁もこの表か、上の表か、理由つきの除外に入ると確かめる。
 */
export const PAGES_WITHOUT_MD: readonly string[] = [
  "/about", "/accuracy", "/blog", "/check", "/commitments", "/commitments/aggregator-tier", "/connect/trade-dispute", "/corrections",
  "/data/risk", "/decisions", "/demo", "/ethonline", "/faq", "/for/agent-developers", "/for/operators", "/for/wallets", "/how-verdicts-work",
  "/impact", "/integrations", "/ja", "/ja/legal/notice", "/leaderboard", "/legal/notice", "/legal/privacy", "/legal/terms", "/live", "/memo", "/observatory",
  "/observatory/erc8004", "/observatory/glossary", "/observatory/nearai", "/observatory/state", "/operations", "/operator-log", "/partners",
  "/payee", "/playground", "/pricing", "/reliability", "/reports", "/research/paying-sellers", "/rwa", "/security", "/sellers",
  "/sellers/fix-first", "/sellers/plan", "/sellers/protect", "/signup", "/stats", "/status", "/tokyo", "/trust", "/updates", "/usage/monthly", "/wallets", "/watch",
  "/x402", "/x402/bazaar-price-drift", "/x402/chains", "/x402/refunds", "/x402/report/2026-11", "/x402/report/solana/2026-11",
  "/x402/seller-disputes", "/x402/stablecoin-payments", "/x402/ways-to-check-a-seller",
];
/** 住所に値が入る、文字だけの版が無い頁。/sellers/<host> と /x402/sellers/<host> は入れない（.md で終わるドメインが在る）。 */
export const PAGE_FAMILIES_WITHOUT_MD: readonly { page: string; pattern: RegExp }[] = [
  { page: "/agent/[agentId]", pattern: /^\/agent\/[^/]+$/ },
  { page: "/blog/[slug]", pattern: /^\/blog\/[^/]+$/ },
  { page: "/erc-8004/agents/[chain]/[agentId]", pattern: /^\/erc-8004\/agents\/[^/]+\/[^/]+$/ },
  { page: "/payee/[address]", pattern: /^\/payee\/[^/]+$/ },
  { page: "/reports/[month]", pattern: /^\/reports\/[^/]+$/ },
  { page: "/rwa/[address]", pattern: /^\/rwa\/[^/]+$/ },
  { page: "/x402/chains/[slug]", pattern: /^\/x402\/chains\/[^/]+$/ },
  { page: "/x402/chains/[slug]/sellers", pattern: /^\/x402\/chains\/[^/]+\/sellers$/ },
];

/** `<頁>.md` で、その頁に文字だけの版が無い時だけ true。 */
export function isMdOfPageWithoutMd(pathname: string): boolean {
  if (!pathname.endsWith(".md")) return false;
  const page = pathname.slice(0, -3);
  // /blog/<slug> のうち、表とコードの載る記事には .md がある。
  if (ANSWER_PATHS.includes(page)) return false;
  return PAGES_WITHOUT_MD.includes(page) || PAGE_FAMILIES_WITHOUT_MD.some((f) => f.pattern.test(page));
}

/** 文字で読みたい相手（Accept の名指しか、道具の User-Agent）に返す文字の道。無ければ null。 */
export function markdownPathFor(pathname: string): string | null {
  if (isMdOfPageWithoutMd(pathname)) return null;
  if (pathname === "/") return ENTRY_PATH;
  if (pathname === "/docs") return "/docs/md/index";
  if ((PAGES_WITH_MD as readonly string[]).includes(pathname) || ANSWER_PATHS.includes(pathname) || ERROR_PAGE.test(pathname) || RECORD_PAGE.test(pathname) || SELLER_HOST_PAGE.test(pathname)) return `${MD_ROUTE_PREFIX}${pathname}`;
  const page = /^\/docs\/([a-z-]+)$/.exec(pathname)?.[1];
  return page && page !== "index" && (DOCS_MD_PAGES as readonly string[]).includes(page) ? `/docs/md/${page}` : null;
}

export const frontDoorRewrites = [
  ...ENTRY_ALIASES.map((source) => ({ source, destination: ENTRY_PATH })),
  { source: "/docs.md", destination: "/docs/md/index" },
  { source: "/docs/:page.md", destination: "/docs/md/:page" },
];

/**
 * どの道にも当たらなかった要求だけが来る。
 * 自分で 404 を返す頁と route に渡し、どのヘッダの要求でも番号を関数が決める。
 * rsc は画面の中の移動で Next が付けるヘッダ。Accept は星印だが相手はブラウザなので頁へ渡す。
 */
export const frontDoorFallback = [
  {
    source: "/:path*",
    missing: [
      { type: "header" as const, key: "accept", value: ACCEPTS_HTML_PATTERN },
      { type: "header" as const, key: "rsc" },
    ],
    destination: NOT_FOUND_TEXT_PATH,
  },
  { source: "/:path*", destination: NOT_FOUND_PAGE_PATH },
];
