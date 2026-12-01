import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { breadcrumbJsonLd, pageMetadata, webPageJsonLd } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";

const PATH = "/commitments";

const DESCRIPTION =
  "Published commitment documents that describe what vet402 aims to do on a schedule or budget. They are not guarantees and sit apart from API billing limits.";

export const metadata: Metadata = pageMetadata({
  title: "vet402 commitments",
  description: DESCRIPTION,
  path: PATH,
});

const COMMITMENT_PAGES = [
  {
    href: "/commitments/aggregator-tier",
    title: "Aggregator tier",
    summary:
      "Which sellers vet402 re-checks first for aggregators, target intervals, and spend caps on that lane.",
    published: "2026-11-30",
  },
] as const;

export default async function CommitmentsIndexPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Commitments", path: PATH },
  ]);
  const webPage = webPageJsonLd({
    name: "vet402 commitments",
    description: DESCRIPTION,
    path: PATH,
  });

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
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
      <article className="sheet">
        <h1 className="page-title mt-8">Commitments</h1>
        <p className="doc-p mt-8">
          These pages record what vet402 holds itself to on measurement cadence, fairness, and spend.
          They are published before the related code or settings change so a later change can be checked
          against the text. Pricing tiers raise API quotas and caps. They do not replace or override
          these documents. Operational rules that are not tied to a single product lane live on{" "}
          <Link href="/integrity" className="doc-link">
            Integrity Terms
          </Link>{" "}
          and{" "}
          <Link href="/observatory/methodology" className="doc-link">
            methodology
          </Link>
          .
        </p>
        <ul className="mt-8 divide-y divide-hair border-y border-hair">
          {COMMITMENT_PAGES.map((doc) => (
            <li key={doc.href} className="py-6">
              <h2 className="text-[1.0625rem] font-medium text-brand-deep">
                <Link href={doc.href} className="doc-link">
                  {doc.title}
                </Link>
              </h2>
              <p className="doc-p mt-2">{doc.summary}</p>
              <p className="doc-caption mt-2">Published {doc.published}</p>
            </li>
          ))}
        </ul>
        <p className="doc-p mt-8">
          Plan prices and monthly score quotas are on{" "}
          <Link href="/pricing" className="doc-link">
            pricing
          </Link>
          .
        </p>
      </article>
    </main>
  );
}