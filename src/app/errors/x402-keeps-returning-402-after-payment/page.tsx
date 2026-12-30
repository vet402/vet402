// 困りごとの文を題にした頁（2026-12-28）。文は src/lib/x402-errors/still-402.ts。型は /errors/[slug] と同じ。
import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { ErrorText } from "@/components/errors/ErrorText";
import { AskedAuthorizationHead } from "@/components/site/AskedAuthorizationHead";
import { AuthorizationBeforeFullCheck } from "@/components/site/AuthorizationBeforeFullCheck";
import { AskedPagesRelated } from "@/components/site/AskedPagesRelated";
import { MoneyCheck } from "@/components/errors/MoneyCheck";
import { ASKED_FULL_CHECK_HEADING } from "@/lib/x402/asked-pages-head";
import { readDecoration } from "@/lib/public/records-read";
import { breadcrumbJsonLd, pageMetadata } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { X402_ERRORS_PATH, x402ErrorBySlug, x402ErrorPath } from "@/lib/x402-errors/catalog";
import { getX402ErrorCountsCached } from "@/lib/x402-errors/counts";
import { STILL_402, STILL_402_PATH, still402SeenRows } from "@/lib/x402-errors/still-402";

export const metadata: Metadata = pageMetadata({
  title: STILL_402.title,
  description: STILL_402.description,
  path: STILL_402_PATH,
  markdown: true,
});

export default async function Still402Page() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  // 件数は飾り。読めなくても確かめ方は出す（その時は数を書かない）。
  const seen = still402SeenRows(await readDecoration(() => getX402ErrorCountsCached(), null));
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "x402 errors", path: X402_ERRORS_PATH },
    { name: STILL_402.title, path: STILL_402_PATH },
  ]);
  const { labels } = STILL_402;
  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet space-y-8 text-[0.8125rem] text-brand">
        <script
          type="application/ld+json"
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }}
        />
        <header className="space-y-4">
          <p className="doc-caption mt-8">
            <Link href={X402_ERRORS_PATH} className="doc-link inline-flex min-h-11 items-center">
              x402 errors
            </Link>
          </p>
          <h1 className="page-title">{STILL_402.title}</h1>
          {STILL_402.lead.map((s) => (
            <p key={s} className="doc-p">
              {s}
            </p>
          ))}
        </header>

        <AskedAuthorizationHead />
        <AskedPagesRelated self={STILL_402_PATH} />

        <AuthorizationBeforeFullCheck />

        <MoneyCheck heading={ASKED_FULL_CHECK_HEADING} />

        <section aria-labelledby="next" className="space-y-3">
          <h2 id="next" className="sec-head">
            {STILL_402.nextHeading}
          </h2>
          <ol className="list-decimal space-y-2 pl-5 [overflow-wrap:anywhere]">
            {STILL_402.next.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
        </section>

        <section aria-labelledby="causes" className="space-y-6">
          <h2 id="causes" className="sec-head">
            {STILL_402.causesHeading}
          </h2>
          {STILL_402.causes.map((c, i) => (
            <div key={c.title} className="space-y-2 [overflow-wrap:anywhere]">
              <h3 className="font-semibold">
                {i + 1}. {c.title}
              </h3>
              <p className="doc-p">
                <strong>{labels.sign}:</strong> {c.sign}
              </p>
              <p className="doc-p">
                <strong>{labels.money}</strong> {c.money}
              </p>
              <p className="doc-p">
                <strong>{labels.check}:</strong> {c.check}
              </p>
              <p className="doc-p">
                <strong>{labels.fix}:</strong> {c.fix}
              </p>
              <ul>
                {c.slugs.map((slug) => (
                  <li key={slug}>
                    <Link href={x402ErrorPath(slug)} className="doc-link inline-flex min-h-11 items-center">
                      <code>
                        <ErrorText text={x402ErrorBySlug(slug)!.text} />
                      </code>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>

        <section aria-labelledby="seller" className="space-y-3">
          <h2 id="seller" className="sec-head">
            {STILL_402.sellerHeading}
          </h2>
          <ul className="list-disc space-y-2 pl-5 [overflow-wrap:anywhere]">
            {STILL_402.sellerFix.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="seen" className="space-y-3">
          <h2 id="seen" className="sec-head">
            {STILL_402.seenHeading}
          </h2>
          <p className="doc-p">{seen.length > 0 ? STILL_402.seenIntro : STILL_402.seenUnread}</p>
          {seen.length > 0 ? (
            <ul className="list-disc space-y-2 pl-5 [overflow-wrap:anywhere]">
              {seen.map((r) => (
                <li key={r.path}>
                  <code>
                    <ErrorText text={r.text} />
                  </code>
                  : {r.sentence}
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        <section aria-labelledby="sources" className="space-y-3">
          <h2 id="sources" className="sec-head">
            Sources
          </h2>
          <ul>
            {STILL_402.source.map((s) => (
              <li key={s.url}>
                <a href={s.url} className="doc-link inline-flex min-h-11 items-center" rel="noopener">
                  {s.label}
                </a>
              </li>
            ))}
          </ul>
        </section>
      </article>
    </main>
  );
}
