import type { Metadata } from "next";
import { isRecordsUnread, readDecoration, readRecord } from "@/lib/public/records-read";
import { PublicRecordsFailedPage } from "@/components/site/PublicRecordsFailedPage";
import Link from "next/link";
import { headers } from "next/headers";
import { GLOSSARY_OG_DESCRIPTION, GLOSSARY_OG_TITLE } from "@/lib/og/glossary-copy";
import { pageMetadata, breadcrumbJsonLd } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { TableScroll } from "@/components/site/TableScroll";
import { WideColumn } from "@/components/site/WideColumn";
import {
  getCoverageShareCached,
  getObservatoryStatsCached,
} from "@/lib/observatory/cached-reads";
import { getDecisionFeed30Cached, withoutReadAt } from "@/lib/observatory/impact-cached-reads";
import { getIndexableSellerHostsCached } from "@/lib/sellers/seller-index";
import {
  daysRunningFromReadAt,
  formatEndpointSettledRelations,
  METRICS_GLOSSARY,
  readMetricValue,
  type MetricValueSnapshot,
} from "@/lib/observatory/metrics-glossary";

export const metadata: Metadata = pageMetadata({
  title: GLOSSARY_OG_TITLE,
  description:
    "One name per published number from vet402's observatory state: definitions, counting rules, API fields, and current values.",
  path: "/observatory/glossary",
  perRouteOgImage: true,
});

export const revalidate = 600;

function formatReadAt(iso: string | null): string {
  if (!iso) return "not read";
  return `${iso.slice(0, 16).replace("T", " ")} UTC`;
}

export default async function ObservatoryGlossaryPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const [statsLedger, coverageLedger, decisionsLedger, hosts] = await Promise.all([
    readRecord(() => getObservatoryStatsCached()),
    readRecord(() => getCoverageShareCached()),
    readRecord(() => getDecisionFeed30Cached()),
    readDecoration(() => getIndexableSellerHostsCached(), [] as string[]),
  ]);
  if (isRecordsUnread(statsLedger) || isRecordsUnread(coverageLedger) || isRecordsUnread(decisionsLedger)) {
    return <PublicRecordsFailedPage title="Metrics glossary" />;
  }
  const stats = statsLedger;
  const readAt = stats.readAt ?? null;
  const coverageRead = coverageLedger;
  const decisionsRead = decisionsLedger;
  const coverage = coverageRead
    ? {
        measuredLast7d: coverageRead.measuredLast7d,
        activeEndpoints: coverageRead.activeEndpoints,
        pct: coverageRead.pct,
      }
    : null;
  const decisions = decisionsRead ? withoutReadAt(decisionsRead).totals : null;
  const snapshot: MetricValueSnapshot = {
    stats,
    coverage,
    decisions,
    daysRunning: daysRunningFromReadAt(readAt),
    indexableSellers: hosts.length,
    readAt,
  };

  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Observatory", path: "/observatory" },
    { name: "Metrics glossary", path: "/observatory/glossary" },
  ]);

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet sheet-wide">
        <WideColumn />
        <script
          type="application/ld+json"
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }}
        />

        <div className="page-meta">
          <div className="page-meta-col">
            <span>One name per published number</span>
            <span className="doc-asof">Read at {formatReadAt(readAt)}</span>
          </div>
          <div className="page-meta-col">
            <span>vet402</span>
            <span>
              <Link href="/observatory/state" className="underline">
                State of x402
              </Link>
              {" · "}
              <Link href="/observatory/methodology" className="underline">
                Methodology
              </Link>
            </span>
            <span>Machine: /api/v1/observatory/state</span>
          </div>
        </div>

        <h1 className="page-title mt-8">Observatory metrics glossary</h1>
        <p className="doc-p mt-2 max-w-[62ch] text-brand">
          Each row is one public metric with a single display name. Other pages link here by id. Values come from the
          same cached reads as{" "}
          <Link href="/observatory/state" className="doc-link">
            State of x402
          </Link>
          .
        </p>

        {stats ? (
          <p className="doc-p mt-4 max-w-[62ch] text-brand" id="relations">
            {formatEndpointSettledRelations(stats.l1)}
          </p>
        ) : null}
        <h2 className="sec-head mt-6">
          <span className="sec-no">1.</span>
          <span>Metrics</span>
        </h2>

        <TableScroll label="Observatory metrics glossary">
          <table className="fact-table">
            <caption className="sr-only">Observatory metrics with definitions and current values</caption>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Definition</th>
                <th scope="col">How counted</th>
                <th scope="col">API · field</th>
                <th scope="col" className="num">
                  Value
                </th>
              </tr>
            </thead>
            <tbody>
              {METRICS_GLOSSARY.map((m) => {
                const value = readMetricValue(m, snapshot);
                return (
                  <tr key={m.id} id={m.id}>
                    <td className="align-top font-medium text-brand-deep">{m.name}</td>
                    <td className="align-top text-[0.9375rem] text-brand">{m.definition}</td>
                    <td className="align-top text-[0.9375rem] text-brand-lift">{m.howCounted}</td>
                    <td className="align-top font-mono text-[0.8125rem] text-brand-lift">
                      <div>{m.source.api}</div>
                      <div className="mt-1 text-brand">{m.source.field}</div>
                    </td>
                    <td className="num align-top tabular-nums">
                      {value === null ? "n/a" : value.toLocaleString("en-US")}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableScroll>

        <p className="doc-caption mt-4">
          Values reflect the database read at <time dateTime={readAt ?? undefined}>{formatReadAt(readAt)}</time>.
          Decision totals use the last 30 days. Indexed seller records use the home page gate read, not the state API.
        </p>
      </article>
    </main>
  );
}