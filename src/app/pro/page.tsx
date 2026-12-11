import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { ProUsdcOffer } from "@/components/site/ProUsdcOffer";
import { proUsdcOfferSentence } from "@/lib/billing/pro-usdc-copy";
import { BILLING_PLANS } from "@/lib/billing/plans";
import { breadcrumbJsonLd, pageMetadata, webPageJsonLd } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";

const PATH = "/pro";
const DESCRIPTION = proUsdcOfferSentence();

export const metadata: Metadata = pageMetadata({
  title: "Pro",
  description: DESCRIPTION,
  path: PATH,
});

export default async function ProPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Pro", path: PATH },
  ]);
  const webPage = webPageJsonLd({ name: "Pro", description: DESCRIPTION, path: PATH });

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet">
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
          dangerouslySetInnerHTML={{ __html: safeJsonLd(webPage) }}
        />
        <h1 className="page-title mt-8">Pro</h1>
        <p className="doc-p mt-8">
          The card price for Pro is {BILLING_PLANS.pro.priceLabel}. Limits for Free, Pro, and Scale are on{" "}
          <Link href="/pricing" className="doc-link">
            pricing
          </Link>
          .
        </p>
        <ProUsdcOffer />
      </article>
    </main>
  );
}
