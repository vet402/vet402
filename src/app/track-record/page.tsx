import type { Metadata } from "next";
import { headers } from "next/headers";
import { PublicRecordsFailedPage } from "@/components/site/PublicRecordsFailedPage";
import { TrackRecordBody } from "@/components/site/TrackRecordBody";
import { getTrackRecordCached } from "@/lib/observatory/cached-reads";
import { TRACK_RECORD_DESCRIPTION, TRACK_RECORD_PATH, TRACK_RECORD_TITLE } from "@/lib/observatory/track-record-copy";
import { isRecordsUnread, readRecord } from "@/lib/public/records-read";
import { breadcrumbJsonLd, pageMetadata } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";

/**
 * /track-record（2026-12-28）: vet402 が支払いを送った時に中身が返ったかを、直前の支払いの結果ごとに数える。
 * 数え方は src/lib/observatory/track-record.ts。JSON・.md と同じ 1 つの読みから描く。
 */
export const metadata: Metadata = pageMetadata({
  title: TRACK_RECORD_TITLE,
  description: TRACK_RECORD_DESCRIPTION,
  path: TRACK_RECORD_PATH,
  markdown: true,
});

export default async function TrackRecordPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const record = await readRecord(() => getTrackRecordCached());
  if (isRecordsUnread(record)) return <PublicRecordsFailedPage title={TRACK_RECORD_TITLE} />;
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Track record", path: TRACK_RECORD_PATH },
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
        <TrackRecordBody record={record} />
      </article>
    </main>
  );
}
