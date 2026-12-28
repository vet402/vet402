// 失敗の辞典の 1 頁（2026-12-28 案3）。見出しはエラー文そのもの。件数は読めた時だけ期間つきで出す。
import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import CodeBlock from "@/components/docs/CodeBlock";
import { ErrorText } from "@/components/errors/ErrorText";
import { readDecoration } from "@/lib/public/records-read";
import { breadcrumbJsonLd, pageMetadata } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { X402_ERRORS_PATH, x402ErrorBySlug, x402ErrorPath } from "@/lib/x402-errors/catalog";
import { AFTER_PAY_CHECK, AUTHORIZATION_CHECK } from "@/lib/x402-errors/commands";
import { x402ErrorCountSentence } from "@/lib/x402-errors/count-sentence";
import { getX402ErrorCountsCached } from "@/lib/x402-errors/counts";
import { MONEY_CHECK, x402ErrorDescription, x402ErrorTitle } from "@/lib/x402-errors/shared-text";

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const error = x402ErrorBySlug((await params).slug);
  if (!error) notFound();
  return pageMetadata({
    title: x402ErrorTitle(error),
    description: x402ErrorDescription(error),
    path: x402ErrorPath(error.slug),
    markdown: true,
  });
}

export default async function X402ErrorPage({ params }: Props) {
  const error = x402ErrorBySlug((await params).slug);
  if (!error) notFound();
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  // 件数は飾り。読めなくても確かめ方は出す（その時は数を書かない）。
  const counts = await readDecoration(() => getX402ErrorCountsCached(), null);
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "x402 errors", path: X402_ERRORS_PATH },
    { name: error.text, path: x402ErrorPath(error.slug) },
  ]);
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
          <h1 className="page-title">
            <ErrorText text={error.text} />
          </h1>
          <p className="doc-p">{error.lead}</p>
          <p className="doc-caption [overflow-wrap:anywhere]">
            Raised by: {error.raisedBy}.
            {error.alsoSeenAs.length > 0 ? " Also seen as: " : null}
            {error.alsoSeenAs.map((a, i) => (
              <span key={a}>
                {i > 0 ? ", " : ""}
                <code><ErrorText text={a} /></code>
              </span>
            ))}
          </p>
        </header>

        <section aria-labelledby="next" className="space-y-3">
          <h2 id="next" className="sec-head">
            What to do next
          </h2>
          {error.signNow ? <p className="doc-p">{error.signNow}</p> : null}
          <ol className="list-decimal space-y-2 pl-5 [overflow-wrap:anywhere]">
            {error.next.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
          {error.avoid.map((s) => (
            <p key={s} className="doc-p">
              <strong>{s}</strong>
            </p>
          ))}
          {error.command ? (
            <>
              <h3 className="font-semibold">{error.command.title}</h3>
              <p className="doc-p">{error.command.before}</p>
              <CodeBlock code={error.command.code} label={error.command.title} />
              <p className="doc-p">{error.command.note}</p>
              {error.command.body ? (
                <>
                  <p className="doc-p">{error.command.body.before}</p>
                  <CodeBlock code={error.command.body.code} label={`${error.command.title}, response body`} />
                </>
              ) : null}
            </>
          ) : null}
        </section>

        <section aria-labelledby="money" className="space-y-3">
          <h2 id="money" className="sec-head">
            {MONEY_CHECK.heading}
          </h2>
          <p className="doc-p">
            {error.moneyNote} {MONEY_CHECK.intro}
          </p>
          <p className="doc-p">{MONEY_CHECK.paste}</p>
          <h3 className="font-semibold">{MONEY_CHECK.authorization.title}</h3>
          <p className="doc-p">{MONEY_CHECK.authorization.before}</p>
          <CodeBlock code={AUTHORIZATION_CHECK} label={MONEY_CHECK.authorization.title} />
          <p className="doc-p">
            {MONEY_CHECK.authorization.after}
          </p>
          <h3 className="font-semibold">{MONEY_CHECK.solana.title}</h3>
          <ol className="list-decimal space-y-2 pl-5">
            {MONEY_CHECK.solana.steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
          <p>
            <a href={MONEY_CHECK.solanaUrl} className="doc-link inline-flex min-h-11 items-center" rel="noopener">
              Before retrying a failed payment (SDK README)
            </a>
          </p>
          <h3 className="font-semibold">{MONEY_CHECK.transaction.title}</h3>
          <p className="doc-p">{MONEY_CHECK.transaction.before}</p>
          <CodeBlock code={AFTER_PAY_CHECK} label={MONEY_CHECK.transaction.title} />
          <p className="doc-p">
            {MONEY_CHECK.transaction.after}
          </p>
          <p>
            <Link href="/docs/after-payment" className="doc-link inline-flex min-h-11 items-center">
              What the fields mean
            </Link>
          </p>
        </section>

        <section aria-labelledby="why" className="space-y-3">
          <h2 id="why" className="sec-head">
            Why it happens
          </h2>
          <ul className="list-disc space-y-2 pl-5 [overflow-wrap:anywhere]">
            {error.causes.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </section>

        {error.sellerFix.length > 0 ? (
          <section aria-labelledby="seller" className="space-y-3">
            <h2 id="seller" className="sec-head">
              If you run the seller
            </h2>
            <ul className="list-disc space-y-2 pl-5 [overflow-wrap:anywhere]">
              {error.sellerFix.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          </section>
        ) : null}

        <section aria-labelledby="seen" className="space-y-3">
          <h2 id="seen" className="sec-head">
            In vet402&apos;s own purchases
          </h2>
          <p className="doc-p">{x402ErrorCountSentence(error, counts)}</p>
        </section>

        <section aria-labelledby="sources" className="space-y-3">
          <h2 id="sources" className="sec-head">
            Sources
          </h2>
          <ul>
            {error.source.map((s) => (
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
