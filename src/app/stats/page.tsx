import type { Metadata } from "next";
import TrackView from "@/components/site/TrackView";
import { getDb } from "@/lib/db/client";
import { pageMetadata } from "@/lib/seo";
import { StatsView } from "@/components/stats/StatsView";
import {
  readPublicStats,
  STATS_API_PATH,
  STATS_DESCRIPTION,
  STATS_PATH,
  STATS_TITLE,
  type PublicStatsBody,
} from "@/lib/stats/public-stats";

export const dynamic = "force-dynamic";

export const metadata: Metadata = pageMetadata({
  title: STATS_TITLE,
  description: STATS_DESCRIPTION,
  path: STATS_PATH,
});

async function readBody(): Promise<PublicStatsBody | null> {
  const db = getDb();
  if (!db) return null;
  try {
    return await readPublicStats(db);
  } catch {
    return null;
  }
}

export default async function StatsPage() {
  const body = await readBody();

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <TrackView event="stats_view" />
      <article className="sheet space-y-6 text-[0.84375rem] text-brand">
        <header className="space-y-3 border-b border-hair pb-6">
          <h1 className="page-title">{STATS_TITLE}</h1>
          <p className="max-w-[62ch]">
            How much vet402 is used, counted from its own tables each time this page is read. Small numbers and zeros
            stay on the page. The same figures are served as signed JSON at{" "}
            <a href={STATS_API_PATH} className="doc-link">
              {STATS_API_PATH}
            </a>
            .
          </p>
          {body ? <p>Read at {body.as_of}.</p> : null}
        </header>
        <StatsView body={body} />
      </article>
    </main>
  );
}
