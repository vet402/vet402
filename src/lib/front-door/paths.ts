// ============================================================
// 文字だけの版の置き場（2026-12-28）。proxy と next.config と route が同じ表を読む。
// 短い入口の正は /index.md の 1 つ。ほかの名前は同じ route へ書き換えるだけ。
//   /index.md       llmstxt.org「ファイル名の無い URL は index.md か index.html.md」
//   /index.html.md  同上
//   /AGENTS.md      エージェント向けの説明の名前として広く使われる（リポの習慣）。12/28 の実測で推測された名前
//   /skill.md       Mintlify が文書サイトの根に置く名前
// 入口: ENTRY_PATH、ENTRY_ALIASES、DOCS_MD_PAGES、PAGES_WITH_MD、markdownPathFor、frontDoorRewrites、frontDoorFallback。
// ============================================================
import { ACCEPTS_HTML_PATTERN } from "./accept";

export const ENTRY_PATH = "/index.md";
export const ENTRY_ALIASES = ["/index.html.md", "/AGENTS.md", "/skill.md"] as const;

/** /docs/<page>.md で読める頁。index は /docs.md。sdk は文字だけの頁で HTML 版は無い。 */
export const DOCS_MD_PAGES = ["index", "api", "mcp", "safe-pay", "receipts", "after-payment", "catalogs", "sdk"] as const;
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
  "/erc-8004", "/errors", "/integrity", "/observatory/methodology", "/track-record", "/x402/agent-payment-safety", "/x402/check-a-seller",
  "/x402/glossary", "/x402/seller-reputation-api", "/x402/statistics", "/x402/trust-score",
] as const;
export type PageWithMd = (typeof PAGES_WITH_MD)[number];
export const MD_ROUTE_PREFIX = "/md";
const ERROR_PAGE = /^\/errors\/[a-z0-9-]+$/;

/** 文字で読みたい相手（Accept の名指しか、道具の User-Agent）に返す文字の道。無ければ null。 */
export function markdownPathFor(pathname: string): string | null {
  if (pathname === "/") return ENTRY_PATH;
  if (pathname === "/docs") return "/docs/md/index";
  if ((PAGES_WITH_MD as readonly string[]).includes(pathname) || ERROR_PAGE.test(pathname)) return `${MD_ROUTE_PREFIX}${pathname}`;
  const page = /^\/docs\/([a-z-]+)$/.exec(pathname)?.[1];
  return page && page !== "index" && page !== "sdk" && (DOCS_MD_PAGES as readonly string[]).includes(page) ? `/docs/md/${page}` : null;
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
