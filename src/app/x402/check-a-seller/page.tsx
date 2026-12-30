import type { Metadata } from "next";
import { readDecoration } from "@/lib/public/records-read";
import Link from "next/link";
import { headers } from "next/headers";
import { freeRangeSentence, KEYLESS_READ_STOP, keylessDecisionPerMinute } from "@/lib/api/keyless-limits";
import { CHECK_SELLER, GUIDE_UPDATED } from "@/components/site/x402-answers";
import CodeBlock from "@/components/docs/CodeBlock";
import {
  CHECK_SELLER_COMMAND,
  CHECK_SELLER_COMMAND_NOTE,
  CHECK_SELLER_PROBE_COMMAND,
  CHECK_SELLER_PROBE_NOTE,
  CHECK_SELLER_SECTIONS,
  CHECK_SELLER_STEPS,
  CHECK_SELLER_UPDATED,
} from "@/lib/x402/check-a-seller-sections";
import { AskedPagesRelated } from "@/components/site/AskedPagesRelated";
import { PasteCheckEmbed } from "@/components/site/home/PasteCheckEmbed";
import { TableScroll } from "@/components/site/TableScroll";
import {
  CHECK_SELLER_FIELD_TABLE_HEAD,
  CHECK_SELLER_FIELD_TABLE_ROWS,
  CHECK_SELLER_HEAD_CHECK_NOTE,
  CHECK_SELLER_HEAD_LEAD,
} from "@/lib/x402/asked-pages-head";
import { articleJsonLd, breadcrumbJsonLd, pageMetadata } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { getObservatoryStatsCached } from "@/lib/observatory/cached-reads";
import { AeoFaqBlock } from "@/components/site/AeoFaqBlock";
import { X402LedgerReadLabel } from "@/components/site/X402LedgerReadLabel";
import { checkASellerFaq, faqPageJsonLd, howToJsonLd } from "@/lib/x402/aeo-faqs";
import { SITE_URL } from "@/lib/site-url";

const PAGE = CHECK_SELLER;

export const metadata: Metadata = pageMetadata({
  title: PAGE.title,
  description: PAGE.description,
  path: PAGE.path,
  markdown: true,
  perRouteOgImage: true,
});

// 2026-11-30 AI citation (Q1, Q9): FAQPage and HowTo, with the ledger counts and the time they were read.
export const revalidate = 300;

export default async function CheckSellerPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  // 件数は飾り。読めなくても手順と表は出す（その時は数を書かない）。
  const stats = await readDecoration(() => getObservatoryStatsCached(), null);
  const readAt = stats?.readAt ?? null;
  const faq = checkASellerFaq(stats?.l1 ?? null, readAt);
  const howTo = howToJsonLd({
    name: PAGE.h1,
    description: PAGE.description,
    url: `${SITE_URL}${PAGE.path}`,
    steps: CHECK_SELLER_STEPS.map((text, i) => ({ name: ["Read the 402", "Check the terms", "Read vet402 record", "Compare the 402"][i]!, text })),
  });
  const article = articleJsonLd({
    headline: PAGE.h1,
    description: PAGE.description,
    path: PAGE.path,
    datePublished: GUIDE_UPDATED,
    dateModified: CHECK_SELLER_UPDATED,
  });
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Check a seller", path: PAGE.path },
  ]);

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet">
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(article) }} />
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }} />
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(faqPageJsonLd(faq)) }} />
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(howTo) }} />

        <div className="page-meta">
          <div className="page-meta-col">
            <span>Before an agent pays</span>
            {readAt ? <X402LedgerReadLabel readAt={readAt} /> : <span>Ledger unread</span>}
          </div>
          <div className="page-meta-col">
            <span>vet402</span>
            <span>{CHECK_SELLER_UPDATED}</span>
          </div>
        </div>

        <h1 className="page-title mt-8">{PAGE.h1}</h1>
        <p className="doc-p">{CHECK_SELLER_HEAD_LEAD[0]}</p>
        <p className="doc-p">{CHECK_SELLER_HEAD_LEAD[1]}</p>
        <div className="mt-4">
          <CodeBlock code={CHECK_SELLER_PROBE_COMMAND} label="Read the seller 402 (no payment)" />
        </div>
        <p className="doc-p">{CHECK_SELLER_PROBE_NOTE}</p>
        <div className="mt-4">
          <CodeBlock code={CHECK_SELLER_COMMAND} label="vet402 check for the same URL" />
        </div>
        <p className="doc-p">{CHECK_SELLER_HEAD_CHECK_NOTE}</p>
        <TableScroll label="Fields to read from the 402">
          <table className="doc-table mt-4 w-full">
            <thead>
              <tr>
                {CHECK_SELLER_FIELD_TABLE_HEAD.map((h) => (
                  <th key={h} className="text-left">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {CHECK_SELLER_FIELD_TABLE_ROWS.map((row) => (
                <tr key={row[0]}>
                  <td>
                    <code>{row[0]}</code>
                  </td>
                  <td>{row[1]}</td>
                  <td>{row[2]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
        <AskedPagesRelated self={PAGE.path} />
        <h2 className="sec-head mt-8">
          <span className="sec-no">—</span>
          <span>Steps in detail</span>
        </h2>
        <ol className="mt-4 list-decimal space-y-2 pl-5 text-brand">
          {CHECK_SELLER_STEPS.map((step) => (
            <li key={step} className="doc-p">
              {step}
            </li>
          ))}
        </ol>
        {PAGE.lead.slice(2).map((sentence) => (
          <p key={sentence} className="doc-p">
            {sentence}
          </p>
        ))}
        <PasteCheckEmbed />

        <h2 className="sec-head">
          <span className="sec-no">1.</span>
          <span>{CHECK_SELLER_SECTIONS.read402.title}</span>
        </h2>
        <p className="doc-p">{CHECK_SELLER_SECTIONS.read402.body}</p>

        <h2 className="sec-head">
          <span className="sec-no">2.</span>
          <span>{CHECK_SELLER_SECTIONS.checkByUrl.title}</span>
        </h2>
        <p className="doc-p">
          <code>GET /api/v1/check?url=</code> returns what vet402 recorded when it paid that x402 URL, including{" "}
          <code>recommendation</code>, <code>delivery</code>, <code>verified_terms</code>, and recent purchases. It
          needs no API key. {freeRangeSentence()} Shapes are in the{" "}
          <Link href="/docs/api" className="doc-link">
            API reference
          </Link>
          .
        </p>
        <div className="mt-4">
          <CodeBlock code={CHECK_SELLER_COMMAND} label="Read vet402 purchases for the URL" />
        </div>
        <p className="doc-p">{CHECK_SELLER_COMMAND_NOTE}</p>

        <h2 className="sec-head">
          <span className="sec-no">3.</span>
          <span>{CHECK_SELLER_SECTIONS.bazaarDelivery.title}</span>
        </h2>
        <p className="doc-p">{CHECK_SELLER_SECTIONS.bazaarDelivery.body}</p>

        <h2 className="sec-head">
          <span className="sec-no">4.</span>
          <span>{CHECK_SELLER_SECTIONS.readDecision.title}</span>
        </h2>
        <p className="doc-p">
          When you already hold a <code>resource_id</code>,{" "}
          <code>GET /api/v1/resources/{"{resourceId}"}/decision</code> returns the L0, L1, and L2 facts for that
          resource, with an ALLOW, WARN, or BLOCK recommendation. While keyless reads are on, the route answers with no
          API key, at {keylessDecisionPerMinute()} requests a minute per IP. {KEYLESS_READ_STOP} Reason codes and{" "}
          <code>verified_terms</code> travel in the same document.
        </p>

        <h2 className="sec-head">
          <span className="sec-no">5.</span>
          <span>{CHECK_SELLER_SECTIONS.purchaseRecord.title}</span>
        </h2>
        <p className="doc-p">
          An observatory endpoint page lists the purchases vet402 made, with the chain, the HTTP status, and the
          settlement vet402 re-read. Start from the{" "}
          <Link href="/observatory" className="doc-link">
            observatory
          </Link>{" "}
          or from{" "}
          <Link href="/observatory/state" className="doc-link">
            State of x402
          </Link>
          . Sellers on Base can open their own results at{" "}
          <Link href="/sellers" className="doc-link">
            /sellers
          </Link>
          .
        </p>

        <h2 className="sec-head">
          <span className="sec-no">6.</span>
          <span>{CHECK_SELLER_SECTIONS.compareTerms.title}</span>
        </h2>
        <p className="doc-p">
          <code>verified_terms</code> carries <code>pay_to</code>, <code>asset</code>, <code>amount</code>,{" "}
          <code>network</code>, and <code>scheme</code> from the last purchase whose delivery vet402 confirmed. Compare
          those fields with the 402 in hand. A higher amount, or a different recipient, asset, network, or scheme, is a
          different offer from the one that was delivered. On XRPL, verified_terms is null.
        </p>
        <p className="doc-p">
          The recommendation records past purchases. vet402 does not insure a payment, hold customer funds, or refund
          one. The 0 to 100 payee, wallet, and agent score APIs were deprecated in September 2026. For a seller check,
          use <code>GET /api/v1/check?url=</code> or <code>GET /api/v1/resources/{"{resourceId}"}/decision</code>. A
          score is a separate signal from an L0 to L2 result, as the{" "}
          <Link href="/faq" className="doc-link">
            FAQ
          </Link>{" "}
          states. How the payment itself moves, including USDC, is{" "}
          <Link href="/x402/stablecoin-payments" className="doc-link">
            How AI agents pay with stablecoins
          </Link>
          .
        </p>

        <p className="doc-p">
          Whether sellers deliver after payment is measured in{" "}
          <Link href="/blog/do-x402-sellers-deliver-after-payment-2026-11" className="doc-link">
            do x402 sellers deliver after payment
          </Link>
          .
        </p>

        <AeoFaqBlock faq={faq} sectionNo={6} />
      </article>
    </main>
  );
}
