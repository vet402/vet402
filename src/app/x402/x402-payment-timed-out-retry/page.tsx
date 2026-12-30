import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { AskedAuthorizationHead } from "@/components/site/AskedAuthorizationHead";
import { AuthorizationBeforeFullCheck } from "@/components/site/AuthorizationBeforeFullCheck";
import { AskedPagesRelated } from "@/components/site/AskedPagesRelated";
import CodeBlock from "@/components/docs/CodeBlock";
import { ASKED_FULL_CHECK_FRAGMENT, ASKED_FULL_CHECK_HEADING } from "@/lib/x402/asked-pages-head";
import { MONEY_CHECK } from "@/lib/x402-errors/shared-text";
import { articleJsonLd, breadcrumbJsonLd, pageMetadata } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import {
  TIMEOUT_AFTER_PAY_CHECK,
  TIMEOUT_AUTHORIZATION_CHECK,
  TIMEOUT_RESULT_ROWS,
  X402_PAYMENT_TIMEOUT_RETRY_PAGE,
  X402_PAYMENT_TIMEOUT_RETRY_PUBLISHED,
} from "@/lib/x402/x402-payment-timeout-retry-sections";

const PAGE = X402_PAYMENT_TIMEOUT_RETRY_PAGE;

export const metadata: Metadata = pageMetadata({
  title: PAGE.title,
  description: PAGE.description,
  path: PAGE.path,
  markdown: true,
});

export const revalidate = 3600;

export default async function X402PaymentTimeoutRetryPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const article = articleJsonLd({
    headline: PAGE.h1,
    description: PAGE.description,
    path: PAGE.path,
    datePublished: X402_PAYMENT_TIMEOUT_RETRY_PUBLISHED,
    dateModified: X402_PAYMENT_TIMEOUT_RETRY_PUBLISHED,
  });
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "x402", path: "/x402" },
    { name: "Payment timeout retry", path: PAGE.path },
  ]);
  const s = PAGE.sections;

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet">
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(article) }} />
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }} />

        <div className="page-meta">
          <div className="page-meta-col">
            <span>After a timeout</span>
            <span>Before you sign again</span>
          </div>
          <div className="page-meta-col">
            <span>vet402</span>
            <span>{X402_PAYMENT_TIMEOUT_RETRY_PUBLISHED}</span>
          </div>
        </div>

        <h1 className="page-title mt-8">{PAGE.h1}</h1>
        {PAGE.lead.map((sentence) => (
          <p key={sentence} className="doc-p">
            {sentence}
          </p>
        ))}
        <AskedAuthorizationHead />
        <AskedPagesRelated self={PAGE.path} />

        <AuthorizationBeforeFullCheck />

        <h2 id={ASKED_FULL_CHECK_FRAGMENT} className="sec-head">
          <span>{ASKED_FULL_CHECK_HEADING}</span>
        </h2>
        <p className="doc-p">{PAGE.fullCheckIntro}</p>
        <h3 className="font-semibold">{MONEY_CHECK.authorization.title}</h3>
        <p className="doc-p">{MONEY_CHECK.authorization.before}</p>
        <CodeBlock code={TIMEOUT_AUTHORIZATION_CHECK} label={MONEY_CHECK.authorization.title} />
        <p className="doc-p">{MONEY_CHECK.authorization.after}</p>
        <h3 className="font-semibold">Transaction check when you have PAYMENT-RESPONSE</h3>
        <p className="doc-p">{MONEY_CHECK.transaction.before}</p>
        <CodeBlock code={TIMEOUT_AFTER_PAY_CHECK} label={MONEY_CHECK.transaction.title} />
        <p className="doc-p">{MONEY_CHECK.transaction.after}</p>
        <h3 className="font-semibold">{MONEY_CHECK.solana.title}</h3>
        <ol className="list-decimal space-y-2 pl-5">
          {MONEY_CHECK.solana.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>

        <h2 className="sec-head">
          <span className="sec-no">1.</span>
          <span>{s.same.title}</span>
        </h2>
        <p className="doc-p">{s.same.body}</p>

        <h2 className="sec-head">
          <span className="sec-no">2.</span>
          <span>{s.new.title}</span>
        </h2>
        <p className="doc-p">{s.new.body}</p>

        <h2 className="sec-head">
          <span className="sec-no">3.</span>
          <span>{s.results.title}</span>
        </h2>
        <p className="doc-p">{s.results.body}</p>
        <table className="doc-table mt-4 w-full">
          <thead>
            <tr>
              <th className="text-left">It prints</th>
              <th className="text-left">What to do</th>
            </tr>
          </thead>
          <tbody>
            {TIMEOUT_RESULT_ROWS.map((r) => (
              <tr key={r.word}>
                <td>
                  <code>{r.word}</code>
                </td>
                <td>{r.means}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <h2 className="sec-head">
          <span className="sec-no">4.</span>
          <span>{s.vet402.title}</span>
        </h2>
        <p className="doc-p">{s.vet402.body}</p>
        <p className="doc-p">
          Full field list:{" "}
          <Link href="/docs/after-payment" className="doc-link">
            /docs/after-payment
          </Link>
          . More error texts:{" "}
          <Link href="/errors" className="doc-link">
            /errors
          </Link>
          .
        </p>
      </article>
    </main>
  );
}