import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { STABLECOIN_PAYMENTS, GUIDE_UPDATED, stablecoinAssetSentence } from "@/components/site/x402-answers";
import { GUIDE_CHAINS } from "@/components/site/x402-guides";
import { articleJsonLd, breadcrumbJsonLd, pageMetadata } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";

const PAGE = STABLECOIN_PAYMENTS;

export const metadata: Metadata = pageMetadata({
  title: PAGE.title,
  description: PAGE.description,
  path: PAGE.path,
});

export default async function StablecoinPaymentsPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const article = articleJsonLd({
    headline: PAGE.h1,
    description: PAGE.description,
    path: PAGE.path,
    datePublished: GUIDE_UPDATED,
  });
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Stablecoin payments", path: PAGE.path },
  ]);

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet">
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(article) }} />
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }} />

        <div className="page-meta">
          <div className="page-meta-col">
            <span>x402 and stablecoins</span>
          </div>
          <div className="page-meta-col">
            <span>vet402</span>
            <span>{GUIDE_UPDATED}</span>
          </div>
        </div>

        <h1 className="page-title mt-8">{PAGE.h1}</h1>
        {PAGE.lead.map((sentence) => (
          <p key={sentence} className="doc-p">
            {sentence}
          </p>
        ))}
        <h2 className="sec-head">
          <span className="sec-no">1.</span>
          <span>What the caller signs</span>
        </h2>
        <p className="doc-p">
          The payment terms travel with the 402. For the common scheme the caller signs an authorization, and a
          facilitator submits it on chain. vet402 records the asset it paid on each purchase.
        </p>
        <p className="doc-p">
          {stablecoinAssetSentence()}
        </p>

        <h2 className="sec-head">
          <span className="sec-no">2.</span>
          <span>What vet402 measures</span>
        </h2>
        <p className="doc-p">
          vet402 sends an unpaid request, reads the 402, and buys when the scheme, the network, the asset, and the price
          match the catalog. A longer note on the protocol is{" "}
          <Link href="/blog/what-is-x402" className="doc-link">
            What is x402
          </Link>
          . How to read a seller before paying is{" "}
          <Link href="/x402/check-a-seller" className="doc-link">
            on its own page
          </Link>
          .
        </p>
        <p className="doc-p">
          Live counts are the{" "}
          <Link href="/x402/chains" className="doc-link">
            chain pages
          </Link>{" "}
          and{" "}
          {/* API route, not a page: a plain anchor avoids an RSC prefetch that answers 400. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a href="/api/v1/observatory/state" className="doc-link">
            /api/v1/observatory/state
          </a>
          . Purchase lanes with a page:{" "}
          {GUIDE_CHAINS.map((c, i) => (
            <span key={c.slug}>
              {i > 0 ? ", " : ""}
              <Link href={`/x402/chains/${c.slug}`} className="doc-link">
                {c.publicName}
              </Link>
            </span>
          ))}
          .
        </p>
      </article>
    </main>
  );
}