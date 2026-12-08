import type { Metadata } from "next";
import { headers } from "next/headers";
import { AggregatorContract } from "@/components/site/AggregatorContract";
import { PricingPageDetails } from "@/components/site/PricingPageDetails";
import { PricingSection } from "@/components/site/PricingSection";
import { PRICING_OG_DESCRIPTION, PRICING_OG_TITLE } from "@/lib/og/pricing-copy";
// Paid plans add watched agents and wallets, webhook endpoints, the Score history API, and more score lookups per month (BILLING_PLANS).
import { breadcrumbJsonLd, pageMetadata, webPageJsonLd } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";

export const metadata: Metadata = {
  ...pageMetadata({
    title: "vet402 pricing: free x402 seller checks, paid limits",
    description: PRICING_OG_DESCRIPTION,
    path: "/pricing",
    perRouteOgImage: true,
  }),
  title: { absolute: "vet402 pricing: free x402 seller checks, paid limits" },
};

export default async function PricingPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Pricing", path: "/pricing" },
  ]);
  const webPage = webPageJsonLd({ name: "vet402 pricing", description: PRICING_OG_DESCRIPTION, path: "/pricing" });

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
        <h1 className="page-title mt-8">vet402 pricing</h1>
        <PricingSection className="mt-8" titleId="pricing-standalone-title" sellerPlanLine />
        <AggregatorContract />
        <PricingPageDetails />
      </article>
    </main>
  );
}