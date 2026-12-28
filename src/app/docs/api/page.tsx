import type { Metadata } from "next";
import ApiDocsRest from "@/components/docs/ApiDocsRest";
import Link from "next/link";
import { API_ENDPOINT_TOC } from "@/lib/docs/api-endpoints-toc";
import { headers } from "next/headers";
import TrackView from "@/components/site/TrackView";
import TrackedLink from "@/components/site/TrackedLink";
import CodeBlock from "@/components/docs/CodeBlock";
import { TryItPanel } from "@/components/docs/TryItPanel";
import DocsToc, { type TocItem } from "@/components/docs/DocsToc";
import { WideColumn } from "@/components/site/WideColumn";
import { URL_PREFIX_EXAMPLE } from "@/lib/url-prefix/answer-refusal";
import { SHORT_FIND_EXAMPLE, SHORT_TX_FORM } from "@/lib/short-url/refusal";
import { SITE_URL } from "@/lib/site-url";
import { KEYLESS_READ_STOP, keylessDailySentence, keylessRatesSentence, keylessResolvePerMinute } from "@/lib/api/keyless-limits";
import { KEYLESS_DAILY_CHECK_LIMIT_LABEL } from "@/lib/keyless-daily/config";
import { DOCS_API_OG_DESCRIPTION, DOCS_API_OG_TITLE } from "@/lib/og/docs-copy";
import { pageMetadata, breadcrumbJsonLd, publisherOrg, webApiJsonLd } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { buildMonth } from "@/lib/build-month";
import { API_DOCS_ANSWER } from "@/lib/docs/api-page-text";
import { CAPABILITY_TAGS } from "@/lib/discovery/capability-tags";
import { inviteRequired } from "@/lib/dashboard/signup-core";
import QuickStart from "@/components/docs/QuickStart";
import { docsKeyedDecisionCurl } from "@/lib/docs/signup-first-call";

// 2026-08-13 UX監査2巡目 [m2]: このページには metadata が無く、layout の
// default（LP と同じ長い表題）をそのまま名乗っていた。template "%s | vet402"
// が効くので、ここは接尾辞なしの固有名だけを書く。
// 2026-08-14: openGraph/twitter/canonical を pageMetadata で個別化。
export const metadata: Metadata = pageMetadata({
  title: DOCS_API_OG_TITLE,
  description: DOCS_API_OG_DESCRIPTION,
  path: "/docs/api",
  markdown: true,
  perRouteOgImage: true,
});

// 2026-08-12 FIX-6: 各エンドポイントを目次から直接指せるようにする。
// 2026-08-11: sticky 簡易目次の項目。リンク先の id は各 <section> と
// 各エンドポイントカードに付けてある。
const TOC: TocItem[] = [
  { href: "#quickstart", label: "Quickstart" },
  { href: "#packages", label: "Packages" },
  { href: "#verdicts", label: "Decision verdicts & reason codes" },
  { href: "#score-bands", label: "Score bands" },
  { href: "#rate-limits", label: "Rate limits" },
  { href: "#capability-tags", label: "Capability tags (use_bucket)" },
  {
    href: "#endpoints",
    label: "Endpoints",
    children: API_ENDPOINT_TOC.map((ep) => ({
      href: `#${ep.id}`,
      label: `${ep.method} ${ep.path.split("?")[0]}`,
    })),
  },
  {
    href: "#score-breakdown",
    label: "Score breakdown",
    children: [{ href: "#payee-score", label: "Payee score" }],
  },
  { href: "#webhooks", label: "Webhooks" },
  { href: "#availability", label: "Availability" },
  { href: "#error-codes", label: "Error codes" },
];


export default async function ApiDocsPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "API reference", path: "/docs/api" },
  ]);
  const article = {
    "@context": "https://schema.org",
    "@type": "TechArticle",
    headline: "API reference",
    description: DOCS_API_OG_DESCRIPTION,
    url: `${SITE_URL}/docs/api`,
    author: publisherOrg(),
    publisher: publisherOrg(),
    inLanguage: "en",
  };
  const webApi = webApiJsonLd({
    name: "vet402 Decision API",
    description: DOCS_API_OG_DESCRIPTION,
  });

  return (
    // 2026-08-06 (320px persona audit A-5): `p-8` had no breakpoint, so a 320px
    // screen lost 64px to the page gutter alone — stacked with the card's px-4
    // and the <pre>'s p-3, the readable code column was 198px (62% of the
    // screen) and the longest response example needed 4.5 screen-widths of
    // horizontal scrubbing. The LP already uses the px-5/md:px-8 pattern; docs
    // was the outlier.
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      {/* 2026-08-06 growth: docs_view marks a visitor doing developer-grade
          evaluation — for an API product this is the aha-stage event in
          growth_ledger.py (the true value moment, a scored API call, happens
          server-side; page events are counted first-party on vet402.com). */}
      <TrackView event="docs_view" />
      <script
        type="application/ld+json"
        nonce={nonce}
        suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }}
      />
      <script
        type="application/ld+json"
        nonce={nonce}
        suppressHydrationWarning
        dangerouslySetInnerHTML={{ __html: safeJsonLd(article) }}
      />
      <script
        type="application/ld+json"
        nonce={nonce}
        suppressHydrationWarning
        dangerouslySetInnerHTML={{ __html: safeJsonLd(webApi) }}
      />

      {/* 2026-08-11 UI監査5: このページはモバイル375pxで約21,000px の一枚岩で、
          「Webhooksの署名検証」を探す読者はスクロールし続ける以外の手段が無かった
          （見出しジャンプはスクリーンリーダー利用者にしか無い）。JSを足さずに
          済ませたいのでネイティブのアンカーだけで組む。header が sticky top-0 /
          h-14 なので、この帯は top-14、飛び先は scroll-mt-32（帯2本ぶん）。 */}
      <DocsToc items={TOC} />

      <WideColumn />
      <article className="sheet sheet-wide mt-6 space-y-10">
        <div>
          <div className="page-meta">
            <div className="page-meta-col">
              <span>Interface: REST v1</span>
              <span>
                {/* この頁のシアン1点。認証の形という事実。2026-09-29.3（監査 6 周目）: 判定と resolve は鍵不要。 */}
                Auth: <span className="text-signal">none for decision &amp; resolve</span>
              </span>
            </div>
            <div className="page-meta-col">
              <span>vet402</span>
              <span>{buildMonth()}</span>
            </div>
          </div>

          <h1 className="page-title mt-8">API reference</h1>
          <p className="mt-3 text-[0.8125rem] text-brand-lift">
            Text version, one line per route:{" "}
            <a href="/docs/api.md" className="doc-link">
              /docs/api.md
            </a>
          </p>
          <QuickStart />
          <p className="mt-3 max-w-[62ch] text-brand">
            Decision API for x402 agent payments.{" "}
            <Link href="/x402/check-a-seller" className="doc-link">
              Check an x402 seller before paying
            </Link>
            .
          </p>
        </div>

        <div className="space-y-3">
        {/* 2026-10-31 AEO: 冒頭が目次と認証の文で、「vet402 とは何か」「払う前にどう確かめるか」に答える文が無かった。 */}
        <p className="text-brand">{API_DOCS_ANSWER}</p>
        <p className="text-brand">
          Related answers:{" "}
          <Link href="/x402/seller-reputation-api" className="doc-link">
            x402 seller reputation API
          </Link>
          ,{" "}
          <Link href="/x402/trust-score" className="doc-link">
            x402 trust score
          </Link>
          ,{" "}
          <Link href="/erc-8004" className="doc-link">
            ERC-8004 reputation feedback from x402 payments
          </Link>
          , and{" "}
          <Link href="/blog/do-x402-sellers-deliver-after-payment-2026-11" className="doc-link">
            do x402 sellers deliver after payment
          </Link>
          .
        </p>
        {/* 2026-09-28 監査: Base URL が break-all で「https://vet」「402.com」と語の途中で
            折れていた。URL は 1 つの要素のまま折り返さない（375px 幅でも 1 行に収まる長さ）。 */}
        {/* 2026-09-29.3（監査 6 周目）: 冒頭が「Bearer API key」で、鍵なしで答える判定と resolve が鍵必須に読めた。 */}
        <p className="text-brand">
          {keylessRatesSentence()}{keylessDailySentence() ? ` ${keylessDailySentence()}` : null} The score, webhook and attest endpoints take an API key in{" "}
          <code className="text-brand-deep">Authorization: Bearer</code>. Base URL:{" "}
          <code className="whitespace-nowrap text-brand-deep">{`${SITE_URL}/api/v1`}</code>
        </p>
        <p className="text-[0.8125rem] text-brand-lift">
          Six main routes in a small schema:{" "}
          <TrackedLink href="/openapi-core.json" event="openapi_click" className="underline" prefetch={false}>
            <code className="text-brand-deep">/openapi-core.json</code>
          </TrackedLink>
          . Full machine-readable schema:{" "}
          {/* 2026-08-06 growth: openapi_click — pulling the machine-readable
              schema signals codegen/tooling-level integration intent, deeper
              than reading the human docs. */}
          <TrackedLink
            href="/openapi.yaml"
            event="openapi_click"
            className="underline"
            prefetch={false}
          >
            <code className="text-brand-deep">/openapi.yaml</code>
          </TrackedLink>
          ,{" "}
          <TrackedLink href="/openapi.json" event="openapi_click" className="underline" prefetch={false}>
            <code className="text-brand-deep">/openapi.json</code>
          </TrackedLink>{" "}
          (also on{" "}
          <TrackedLink
            href="https://github.com/vet402/vet402/blob/main/docs/openapi.yaml"
            event="openapi_click_github"
            className="underline"
          >
            GitHub
          </TrackedLink>
          ).
        </p>
      </div>

      {/* 2026-08-13 UX監査2巡目 [M2]: このページは「Authenticate with Bearer …」
          から始まっていたので、評価しに来た開発者が最初に踏む段が「アカウントを
          作る」だった。鍵無しで叩ける公開パスは実在するのに、それが 13 本の
          エンドポイント表の中ほどに埋まっていて入口として使えていない。
          先頭に、コピーして即動く curl を3本置く。
          下の2本は 2026-08-13 に本番 (vet402.com) で実行して応答を確認済み。 */}
      <section id="quickstart" className="scroll-mt-32 space-y-3">
        <h2 className="sec-head">Quickstart</h2>
        <p className="text-[0.8125rem] text-brand">
          For a buyer agent, start below. Step 1 reads vet402 records with no account, no key, and no signature. Paste
          it as it is. Step 2 needs a free API key from signup.
        </p>

        <div>
          <p className="mb-1 text-xs font-medium uppercase tracking-wide text-brand-lift">
            1. Check an x402 seller before paying (no key)
          </p>
          <CodeBlock
            label="curl: what vet402 recorded when it paid this URL"
            code={`curl '${SITE_URL}/api/v1/check?url=${encodeURIComponent("https://api.exa.ai/search")}&method=POST'`}
          />
          <TryItPanel
            path={`/api/v1/check?url=${encodeURIComponent("https://api.exa.ai/search")}&method=POST`}
            label="GET /api/v1/check?url=…"
          />
          <p className="mt-1 text-[0.8125rem] text-brand-lift">
            Same record as MCP <code className="text-brand-deep">check_x402_seller</code>, which adds a summary first:{" "}
            <code>recommendation</code>, <code>evidence_age</code>, <code>delivery</code>, the newest purchase and the last one that delivered, and{" "}
            <code>verified_terms</code>. Optional <code>method=</code> narrows GET or POST like{" "}
            <code>/api/v1/resolve</code>. {keylessResolvePerMinute()} requests per minute per IP, shared with{" "}
            <code>/api/v1/resolve</code>. {KEYLESS_READ_STOP} This listing is POST on{" "}
            <code className="text-brand-deep">https://api.exa.ai/search</code>.
          </p>
          <p className="mt-1 text-[0.8125rem] text-brand-lift">
            For a tool that can open a page and nothing else, put <code>{SITE_URL}/</code> in front of the URL:{" "}
            <code className="text-brand-deep [overflow-wrap:anywhere]">{URL_PREFIX_EXAMPLE}</code> answers in a few lines
            of plain text and shares the limits of this check. In a shell use <code>curl -sL</code>, because the first
            answer is a redirect. The query string is dropped. Leave API keys and logins out
            of the URL.
          </p>
          <p className="mt-1 text-[0.8125rem] text-brand-lift">
            Two more addresses answer in plain text.{" "}
            <code className="text-brand-deep [overflow-wrap:anywhere]">{SHORT_FIND_EXAMPLE}</code> lists up to three
            sellers for the job after <code>/find/</code> and uses the per-minute limit of{" "}
            <code>GET /api/v1/find</code>. The list is no clearance to pay.{" "}
            <code className="text-brand-deep [overflow-wrap:anywhere]">{SHORT_TX_FORM}</code> reads a payment you made and
            uses the per-minute limit of <code>POST /api/v1/after-pay</code>.
          </p>
          {/* 2026-12-08 監査 r2 B: 偽の鍵でも黙って 200 だった。答えは変えず、x-vet402-key と本文の api_key で知らせる。 */}
          <p className="mt-1 text-[0.8125rem] text-brand-lift">
            A key is not needed here. It changes the answer only for wallets on the block list of its account, which return
            BLOCK, where another caller may read ALLOW or WARN. If you send{" "}
            <code>Authorization</code>, the response has <code>x-vet402-key</code>: <code>valid</code>,{" "}
            <code>invalid</code>, <code>ignored</code> (not a Bearer key) or <code>unchecked</code>. For an invalid key
            the answer still comes back, and the body has <code>api_key.status: &quot;invalid&quot;</code>. Keyed routes
            such as <code>/api/v1/decision</code> answer 401 <code>invalid_api_key</code> for that key.
          </p>
        </div>

        <div>
          <p className="mb-1 text-xs font-medium uppercase tracking-wide text-brand-lift">
            2. Read a resource decision with an API key
          </p>
          <CodeBlock
            label="curl: one keyed decision with Bearer auth"
            code={docsKeyedDecisionCurl(SITE_URL)}
          />
          <p className="mt-1 text-[0.8125rem] text-brand-lift">
            Get a free key on{" "}
            <Link href="/signup" className="doc-link">
              /signup
            </Link>
            , paste the secret into <code className="text-brand-deep">VET402_API_KEY</code>, and run
            this line once. On the Free plan, the first {KEYLESS_DAILY_CHECK_LIMIT_LABEL} decision calls per account each UTC day are free.
            Past those, a call draws one unit from the monthly quota.
          </p>
        </div>
      </section>

      <section id="capability-tags" className="scroll-mt-32 space-y-3">
        <h2 className="sec-head">Capability tags (use_bucket)</h2>
        <p className="max-w-[62ch] text-brand">
          MCP <code className="text-brand-deep">get_price_reference</code> and{" "}
          <code className="text-brand-deep">GET /api/v1/price-reference</code> sit behind{" "}
          <code className="text-brand-deep">PRICE_REFERENCE_ENABLED</code> (default off).
          While the flag is off the HTTP path answers 404 like an unknown API route and MCP does not list the tool.
          When the flag is on they take{" "}
          <code className="text-brand-deep">use_bucket</code> from this closed list.
          A listing enters the signed cohort when an operator tagged that listing with the requested use_bucket.
          vet402 does not infer a use_bucket from the URL path or description. Untagged listings stay out of the signed cohort.
          protect_pass_rate_30d is null in the first release because Protect outcome rows do not yet carry use_bucket.
        </p>
        <ul className="list-disc space-y-1 pl-5 text-brand">
          {CAPABILITY_TAGS.map((tag) => (
            <li key={tag}>
              <code className="text-brand-deep">{tag}</code>
            </li>
          ))}
        </ul>
      </section>

      <ApiDocsRest inviteRequired={inviteRequired()} />

      </article>
    </main>
  );
}
