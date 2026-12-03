import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import ReservationForm from "@/components/site/ReservationForm";
import { breadcrumbJsonLd, pageMetadata, webPageJsonLd } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";

const PATH = "/data/risk";
const DESCRIPTION =
  "A planned per-seller package of delivery rows, verdicts, signed receipts, and sealed-day anchors. vet402 has not published a price and does not take payment on this page.";

export const metadata: Metadata = pageMetadata({
  title: "Risk data",
  description: DESCRIPTION,
  path: PATH,
});

export function RiskDataArticle() {
  return (
    <article className="sheet">
      <h1 className="page-title mt-8">Risk data</h1>
      <p className="doc-p mt-8">
        vet402 is taking reservations for a per-seller package of delivery rows, verdicts, signed receipts, and
        the anchors for the sealed days those rows fall on. The package is for someone who carries risk on
        agent-payment sellers. vet402 has not published a price. This page records an email. vet402 does not take
        payment here.
      </p>
      <h2 className="sec-head mt-10">How this differs from the public export</h2>
      <p className="doc-p">
        The public export is a shared file. The links below are that file. A reserved bundle is cut for one
        seller and handed over as one package. The row set, the age of the file, and the packaging differ from
        the shared export.
      </p>
      <ul className="mt-4 list-disc space-y-2 pl-5 text-[0.9375rem] text-brand">
        <li>
          Purchase ledger CSV:{" "}
          <a href="/api/v1/observatory/export.csv" className="doc-link">
            /api/v1/observatory/export.csv
          </a>
        </li>
        <li>
          Signed receipts:{" "}
          <Link href="/docs/receipts" className="doc-link">
            /docs/receipts
          </Link>
        </li>
        <li>
          Sealed-day anchors:{" "}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a href="/api/v1/observatory/anchors" className="doc-link">
            /api/v1/observatory/anchors
          </a>
        </li>
      </ul>
      <h2 className="sec-head mt-10">Reserve a place</h2>
      <p className="doc-p">
        A listing host is optional. vet402 does not charge a card on this form and does not send mail from this
        list.
      </p>
      <ReservationForm interest="risk_data" />
    </article>
  );
}

export default async function RiskDataPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Risk data", path: PATH },
  ]);
  const webPage = webPageJsonLd({ name: "Risk data", description: DESCRIPTION, path: PATH });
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
      <RiskDataArticle />
    </main>
  );
}
