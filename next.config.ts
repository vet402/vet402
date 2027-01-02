import type { NextConfig } from "next";
import { frontDoorFallback, frontDoorRewrites } from "./src/lib/front-door/paths";

// Content-Security-Policy is no longer set here: it now needs a fresh
// per-request nonce for script-src (replacing 'unsafe-inline'), so it's
// generated and applied in src/proxy.ts instead. The dashboard's one
// dynamic inline style (progress bar width) still relies on
// style-src 'unsafe-inline', which src/proxy.ts also sets.
const securityHeaders = [
  // 2026-08-13 監査 L-1: これまでは Vercel 既定の max-age のみ（includeSubDomains/
  // preload なし）に依存していた。自前で明示し、サブドメインへの平文格下げ攻撃も
  // 塞ぐ。preload は hstspreload.org への登録自体は別途手続きだが、登録要件である
  // このトークンを先に配っておく。
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // 2026-08-06: Vouch was the only one of the three products without this
  // header (Verilot has carried it since 2026-07-22). None of these APIs are
  // used anywhere in the app, so denying them outright costs nothing and
  // removes them from any injected/embedded content's reach.
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
  },
  // 2026-12-03 評価 P2-12: outbound links already use rel=noopener; no cross-origin
  // window.opener flows in the app (grep 2026-12-03). Isolates the browsing context.
  {
    key: "Cross-Origin-Opener-Policy",
    value: "same-origin",
  },
];

const nextConfig: NextConfig = {
  // Docker セルフホスト（Dockerfile）のときだけ standalone 出力。Vercel 本番の
  // ビルド挙動を一切変えないため、無条件では設定しない（Phase 0.2）。
  ...(process.env.DOCKER_BUILD ? { output: "standalone" as const } : {}),
  // 2026-08-05 R&D audit: the three products' headers were compared and Vouch
  // was the only one still advertising its framework. Zero functional value,
  // and a product that sells itself as a trust layer should not volunteer
  // fingerprinting hints it does not have to.
  poweredByHeader: false,
  // 2026-10-31 SEO/LLMO: Next.js streams generateMetadata into <body> for any user agent outside its
  // HTML-limited list, and that list does not name curl, GPTBot, ClaudeBot or PerplexityBot. Measured on
  // production that day with curl -sL: in 40-page samples of /observatory/e/{id}, 6 to 9 pages
  // (intermittent) had no title, description, canonical or OG in <head>. Those readers do not run
  // JavaScript, so every request that sends a User-Agent gets blocking metadata. A request with no
  // User-Agent still gets streaming metadata (Next.js checks the UA before this pattern).
  // If cacheComponents is turned on, /.*/ makes every request bypass the static shell (blocking metadata
  // cannot be served from a prerendered shell); revisit this line first. Both are pinned by
  // tests/seo-aeo-llmo-1031.test.ts.
  htmlLimitedBots: /.*/,
  turbopack: {
    root: process.cwd(),
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
      // 2026-09-04 監査 D・P2: /llms.txt は public/ の静的ファイルで Vercel 既定の
      // `max-age=0, must-revalidate`、/llms-full.txt は route handler で `max-age=3600`
      // （本番実測）。同じ読者向けの同じ種類の文書なので鮮度の約束を揃える。
      // 値は src/app/llms-full.txt/route.ts と同じ（tests/llms-cache-headers.test.ts が固定）。
      {
        source: "/llms.txt",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/.well-known/mcp-registry-auth",
        headers: [{ key: "Content-Type", value: "text/plain; charset=utf-8" }],
      },
      // Agent Skill の配布（2026-11-30・A-L7 R2）。github.com/vet402/vet402-plugin の skills/ と同じバイト（tests/agent-skill-well-known.test.ts）。
      {
        source: "/.well-known/agent-skills/:path*",
        headers: [
          { key: "Content-Type", value: "text/markdown; charset=utf-8" },
          { key: "Cache-Control", value: "public, max-age=3600" },
        ],
      },
      // OpenAI Apps のドメイン確認（2026-11-21）。本文は1行のトークンだけ。
      {
        source: "/.well-known/openai-apps-challenge",
        headers: [{ key: "Content-Type", value: "text/plain; charset=utf-8" }],
      },
      // API キー本体を返す経路と dashboard API は共有キャッシュに載せない（監査 R3 whitehat-06）。
      { source: "/api/signup", headers: [{ key: "Cache-Control", value: "no-store" }] },
      { source: "/api/dashboard/:path*", headers: [{ key: "Cache-Control", value: "no-store" }] },
      // 審査用の資料（2026-11-21 オーナー承認）。リンクせず、検索にも載せない。robots.txt に書くと場所が公開されるので、ヘッダだけで外す。
      { source: "/r/:path*", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" }] },
    ];
  },
  async rewrites() {
    const afterFiles = [
      // llmstxt.org lives at /llms.txt. Some agents still probe
      // /.well-known/llms.txt or /ai.txt; alias them rather than 404.
      { source: "/.well-known/llms.txt", destination: "/llms.txt" },
      { source: "/ai.txt", destination: "/llms.txt" },
      // 2026-10-28: MCP の入口の公開 URL（https://vet402.com/mcp）。実体は src/app/api/mcp/route.ts。
      { source: "/mcp", destination: "/api/mcp" },
      // 2026-12-29: 道具を 3 つに絞った入口。実体は src/app/api/mcp/pay/route.ts。
      { source: "/mcp/pay", destination: "/api/mcp/pay" },
      // 2026-12-05: MCP Server Card（SEP-2127）。<streamable-http-url>/server-card が推奨の場所。実体は src/app/api/mcp/server-card/route.ts。
      { source: "/mcp/server-card", destination: "/api/mcp/server-card" },
      // 2026-12-28: 失敗の辞典の .md 版。実体は src/app/errors/md/[slug]/route.ts。
      { source: "/errors/:slug.md", destination: "/errors/md/:slug" },
      // 2026-12-28: 表とコードの載る記事の .md 版。実体は src/app/blog/md/[slug]/route.ts。
      { source: "/blog/:slug.md", destination: "/blog/md/:slug" },
      { source: "/api/v1/reports/:month.json", destination: "/api/v1/reports/:month" },
      { source: "/api/v1/reports/:month.csv", destination: "/api/v1/reports/csv/:month" },
    ];
    // 2026-12-28: 文字だけの入口（/AGENTS.md・/skill.md・/docs/<頁>.md）と、無い道の答え。表は src/lib/front-door/paths.ts。
    return { beforeFiles: [], afterFiles: [...afterFiles, ...frontDoorRewrites], fallback: frontDoorFallback };
  },
  // 2026-08-06 (JS-disabled / navigation audit): the header's "Pricing" item
  // points at the in-page anchor /#pricing, while direct URLs use /pricing.
  // Since 2026-11-16, /pricing is a standalone public page (no redirect here).
  async redirects() {
    return [
      // 2026-08-23 UX監査: ヘッダーの Method は /#methodology、Verify は /payee を
      // 指しており（内部リンク32本を本番実測して404は0件）、ナビ自体は死んで
      // いない。だが /method・/verify・/methodology はいずれも読者が推測して
      // 打つ形で、実測すると 404 だった。/pricing と同じ話——アンカーやネストした
      // 正典URLは、直打ちと外部からの被リンクでは素の短いパスとして書かれる。
      //
      // /pricing と同じく 307（permanent:false）。将来 Method を独立ページへ
      // 昇格させる可能性があり、恒久リダイレクトのキャッシュと戦いたくない。
      { source: "/method", destination: "/#methodology", permanent: false },
      // 正典は /observatory/methodology。短い方を打った読者を正典へ送る。
      { source: "/methodology", destination: "/observatory/methodology", permanent: false },
      { source: "/verify", destination: "/payee", permanent: false },
      // 売り手が推測して打つ道。道具には短い文字、ブラウザは /docs/sellers から /sellers へ進む。
      { source: "/for-sellers", destination: "/docs/sellers", permanent: false },
      // /check is not its own page by design (f57e91d1, 2026-11-21): the seller check lives in one place, the
      // home paste field, and the nav, FAQ, About and Observatory all link there. A trial user on 2026-12-07 read
      // the jump as odd mostly because the delivered-share table under the field showed white on the dark theme
      // (fixed in home.module.css). Kept as 307 so a future standalone /check page has no cached 308 to fight.
      // 2026-12-08 audit r2 B/C: /check?url=<x402 URL> is a page (src/app/check/page.tsx) with the verdict drawn on the
      // server, so it reads without JS. Only /check without `url` still goes to the home paste field.
      { source: "/check", missing: [{ type: "query", key: "url" }], destination: "/#lp-paste-url", permanent: false },
      // 2026-12-12: /docs is HTML only when Accept includes text/html (src/app/docs/page.tsx).
      // Missing Accept, star-slash-star, and application/json stay a 308 from src/proxy.ts.
      // The redirect is not in this list: config redirects run before the proxy and would
      // send browsers to /docs/api as well. /agent stays unguessed.
      // 2026-12-27: Short legal and contact paths readers guess. 308 (permanent:true); query
      // strings pass through per Next.js redirect defaults.
      { source: "/terms", destination: "/legal/terms", permanent: true },
      { source: "/privacy", destination: "/legal/privacy", permanent: true },
      { source: "/legal", destination: "/legal/notice", permanent: true },
      {
        source: "/tokushoho",
        destination: "/legal/notice#commercial-transactions",
        permanent: true,
      },
      { source: "/contact", destination: "/legal/notice#contact", permanent: true },
      // 2027-01-03: Longer names that visitors type for the same pages. Each returned 404 in the request log.
      { source: "/contact-us", destination: "/legal/notice#contact", permanent: true },
      { source: "/support", destination: "/legal/notice#contact", permanent: true },
      { source: "/terms-of-service", destination: "/legal/terms", permanent: true },
      { source: "/privacy-policy", destination: "/legal/privacy", permanent: true },
      { source: "/about-us", destination: "/about", permanent: true },
      // 2026-11-27 SEO: /erc8004 (no hyphen) is how the standard is often typed and it returned 404.
      // The canonical page is /erc-8004 and will not move, so 308.
      { source: "/erc8004", destination: "/erc-8004", permanent: true },
      // /x402 は検索語そのもの。ピラーページとして残す（2026-11-10）。リダイレクトは削除。
      // 2026-08-19: note.com's link auto-embed (and its explicit "埋め込み"
      // insert command) silently fails to build a card for any URL with a
      // query string — verified by hand in the Sen note.com editor and
      // already fixed the same way on Verilot (verilot.app/s/sen-note-a|b,
      // 2026-08-16). Same bug, same fix here: a query-string-free short path
      // that redirects to the real UTM-tagged destination, so note's embed
      // fetcher can follow it and read the landed page's OGP tags while
      // Plausible still sees the full utm_source/medium/campaign/content.
      {
        source: "/s/sen-note-a",
        destination:
          "/?utm_source=sen_note&utm_medium=cta&utm_campaign=vouch&utm_content=sen_note_a",
        permanent: false,
      },
      {
        source: "/s/sen-note-b",
        destination:
          "/?utm_source=sen_note&utm_medium=cta&utm_campaign=vouch&utm_content=sen_note_b",
        permanent: false,
      },
      // 2026-08-13 UX監査R1 [B2]: 旧 Vercel ドメイン
      // agent-trust-tawny.vercel.app が本番とバイト同一の複製を配信し続けて
      // いた（実測: HTTP 200、同じ HTML）。GitHub リポの homepage も当時そこを
      // 指していた。同じ文書が2つの正典を持つと、被リンクと索引が割れるだけ
      // でなく、「どちらが本物か」を読者が判定できない — 検証を売る製品が
      // 自分の身元で それをやっているのは、llms.txt が第三者ドメインを
      // 否認しているのと辻褄が合わない。
      //
      // ホスト一致の恒久リダイレクト。パスは保存する（旧ドメインの深いリンクが
      // トップに落ちない）。308 = permanent:true で、メソッドと本文を保つ
      // （301 は POST を GET に変える）。
      {
        source: "/:path*",
        has: [{ type: "host", value: "agent-trust-tawny.vercel.app" }],
        destination: "https://vet402.com/:path*",
        permanent: true,
      },
      // 2026-08-19: www.vet402.com served a full byte-identical copy at HTTP 200
      // (canonical correctly pointed at the apex, so index consolidation held,
      // but a verification product should not answer on two hosts). Same
      // host-match 308 as above: fold www onto the apex, preserving the path.
      {
        source: "/:path*",
        has: [{ type: "host", value: "www.vet402.com" }],
        destination: "https://vet402.com/:path*",
        permanent: true,
      },
    ];
  },
};

export default nextConfig;
