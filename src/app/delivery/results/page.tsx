import type { Metadata } from "next";
import { headers } from "next/headers";
import { PublicRecordsFailedPage } from "@/components/site/PublicRecordsFailedPage";
import { DeliveryResultsBody } from "@/components/site/DeliveryResultsBody";
import { getDeliveryResultsCached } from "@/lib/observatory/cached-reads";
import {
  DELIVERY_RESULTS_DESCRIPTION,
  DELIVERY_RESULTS_PATH,
  DELIVERY_RESULTS_TITLE,
} from "@/lib/delivery/delivery-results-copy";
import { isRecordsUnread, readRecord } from "@/lib/public/records-read";
import { breadcrumbJsonLd, pageMetadata } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";

export const metadata: Metadata = pageMetadata({
  title: DELIVERY_RESULTS_TITLE,
  description: DELIVERY_RESULTS_DESCRIPTION,
  path: DELIVERY_RESULTS_PATH,
  markdown: true,
});

export const revalidate = 300;

export default async function DeliveryResultsPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const record = await readRecord(() => getDeliveryResultsCached());
  if (isRecordsUnread(record)) return <PublicRecordsFailedPage title={DELIVERY_RESULTS_TITLE} />;
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Delivery results", path: DELIVERY_RESULTS_PATH },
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
        <DeliveryResultsBody data={record} />
      </article>
    </main>
  );
}