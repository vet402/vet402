import type { Metadata } from "next";
import { readPublicRecords } from "@/lib/public/records-read";
import { RecordsUnreadNotice } from "@/components/site/RecordsUnreadNotice";
import Link from "next/link";
import { headers } from "next/headers";
import {
  breadcrumbJsonLd,
  citeAs,
  DATA_LICENSE_URL,
  datasetJsonLd,
  pageMetadata,
  webPageJsonLd,
} from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { SITE_URL } from "@/lib/site-url";
import { getObservatoryStatsCached } from "@/lib/observatory/cached-reads";
import { publicChainLabel } from "@/lib/observatory/chains";
import { TableScroll } from "@/components/site/TableScroll";
import { GUIDE_UPDATED } from "@/components/site/x402-answers";
import { PINNED_ASSETS_WITH_ISSUER_TEXT } from "@/lib/observatory/settlement-assets";
import { AeoFaqBlock } from "@/components/site/AeoFaqBlock";
import { X402LedgerReadLabel } from "@/components/site/X402LedgerReadLabel";
import { faqPageJsonLd, statisticsFaq, statisticsHeadlineSentence } from "@/lib/x402/aeo-faqs";
import {
  STATISTICS_DEFINITIONS,
  STATISTICS_PAGE_DESCRIPTION,
  STATISTICS_PAGE_TITLE,
} from "@/lib/x402/statistics-sections";
import { MetricGlossaryLink } from "@/components/observatory/MetricGlossaryLink";
import { CatalogUsabilityLine } from "@/components/observatory/CatalogUsabilityLine";
import { metricByField } from "@/lib/observatory/metrics-glossary";

const PATH = "/x402/statistics";

export { STATISTICS_PAGE_DESCRIPTION, STATISTICS_PAGE_TITLE, STATISTICS_DEFINITIONS };

export const metadata: Metadata = pageMetadata({
  title: STATISTICS_PAGE_TITLE,
  description: STATISTICS_PAGE_DESCRIPTION,
  path: PATH,
  markdown: true,
  perRouteOgImage: true,
});

export const revalidate = 300;

function fmt(n: number): string {
  return n.toLocaleString("en-US");
}

export default async function X402StatisticsPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const statsRead = await readPublicRecords(() => getObservatoryStatsCached());
  const statsUnread = !statsRead.ok;
  const stats = statsRead.ok ? statsRead.value : null;
  const live = statsRead.ok;
  const readAt = stats?.readAt ?? null;
  const rows = stats?.l1.byChain ?? [];

  const answerLead = live && stats && readAt ? statisticsHeadlineSentence(stats.l1, readAt) : null;

  const dataset = live && readAt
    ? datasetJsonLd({
        name: "x402 purchase statistics",
        citeName: "observatory",
        description: STATISTICS_PAGE_DESCRIPTION,
        path: PATH,
        citeUrl: `${SITE_URL}/api/v1/observatory/state`,
        retrievedAt: readAt,
        // Verbatim L1 clause of the /observatory/state Dataset measurementTechnique.
        measurementTechnique:
          "L1: a real-money purchase of that chain's pinned asset (" +
          PINNED_ASSETS_WITH_ISSUER_TEXT +
          ") made under vet402's own User-Agent, with the settlement transaction re-read on-chain before it is called settled.",
        variableMeasured: [
          "L1 paid purchase attempts",
          "L1 settled with on-chain receipt",
          "L1 delivered",
          "L1 settled but not delivered",
          "endpoints purchased from",
          "endpoints with at least one delivery",
        ],
        keywords: ["x402", "x402 statistics", "delivery rate", "L1", "settled", "delivered"],
        distribution: [
          {
            name: "Observatory state JSON",
            encodingFormat: "application/json",
            contentUrl: `${SITE_URL}/api/v1/observatory/state`,
          },
        ],
      })
    : null;

  const webPage = webPageJsonLd({
    name: STATISTICS_PAGE_TITLE,
    description: STATISTICS_PAGE_DESCRIPTION,
    path: PATH,
    isBasedOn: `${SITE_URL}/api/v1/observatory/state`,
  });

  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "x402", path: "/x402" },
    { name: "Statistics", path: PATH },
  ]);

  const measures = live && stats
    ? (
        [
          { key: "l1.attempts", value: stats.l1.attempts, definition: STATISTICS_DEFINITIONS.attempts },
          { key: "l1.settled", value: stats.l1.settled, definition: STATISTICS_DEFINITIONS.settled },
          { key: "l1.delivered", value: stats.l1.delivered, definition: STATISTICS_DEFINITIONS.delivered },
          {
            key: "l1.settledNotDelivered",
            value: stats.l1.settledNotDelivered,
            definition: STATISTICS_DEFINITIONS.settledNotDelivered,
          },
          {
            key: "l1.endpointsAttempted",
            value: stats.l1.endpointsAttempted,
            definition: STATISTICS_DEFINITIONS.endpointsAttempted,
          },
          {
            key: "l1.endpointsDelivered",
            value: stats.l1.endpointsDelivered,
            definition: STATISTICS_DEFINITIONS.endpointsDelivered,
          },
        ] as const
      ).map((m) => ({
        ...m,
        label: metricByField(m.key)?.name ?? m.key,
        glossaryId: metricByField(m.key)?.id,
      }))
    : [];
  const faq = statisticsFaq(live, readAt, stats);

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet">
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(webPage) }} />
        {dataset ? (
          <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(dataset) }} />
        ) : null}
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }} />
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(faqPageJsonLd(faq)) }} />

        <div className="page-meta">
          <div className="page-meta-col">
            <span>L1 ledger</span>
            {live && readAt ? (
              <X402LedgerReadLabel readAt={readAt} />
            ) : (
              <span>Ledger unread</span>
            )}
          </div>
          <div className="page-meta-col">
            <span>vet402</span>
            <span>
              <Link href="/observatory/state" className="underline">
                State of x402
              </Link>
            </span>
            <span>
              Guide published <time dateTime={GUIDE_UPDATED}>{GUIDE_UPDATED}</time>
            </span>
          </div>
        </div>

        <h1 className="page-title mt-8">x402 purchase statistics</h1>
        {answerLead ? (
          <p className="doc-p text-brand-deep font-medium">{answerLead}</p>
        ) : (
          <RecordsUnreadNotice className="doc-p" />
        )}
        <p className="doc-p">
          vet402 buys from public x402 sellers with real money. For each paid request it records whether the transfer
          settled on-chain and whether the response counted as delivered. The same figures appear on{" "}
          <Link href="/observatory/state" className="doc-link">
            State of x402
          </Link>
          .
        </p>
        {live && stats?.catalogUsability && readAt ? (
          <CatalogUsabilityLine u={stats.catalogUsability} readDate={readAt.slice(0, 10)} />
        ) : null}
        <h2 className="sec-head">
          <span className="sec-no">1.</span>
          <span>Headline counts</span>
        </h2>
        {!live ? (
          <RecordsUnreadNotice className="doc-p" />
        ) : (
          <TableScroll label="x402 L1 purchase statistics">
            <table className="fact-table">
              <caption className="sr-only">x402 L1 purchase statistics from the observatory state</caption>
              <thead>
                <tr>
                  <th scope="col">Field</th>
                  <th scope="col" className="num">
                    Count
                  </th>
                  <th scope="col">Definition</th>
                </tr>
              </thead>
              <tbody>
                {measures.map((m) => (
                  <tr key={m.key}>
                    <td className="text-brand">
                      <code>{m.key}</code>
                      <div className="mt-1 text-brand-lift">
                        {m.glossaryId ? <MetricGlossaryLink id={m.glossaryId} /> : m.label}
                      </div>
                    </td>
                    <td className="num">{fmt(m.value)}</td>
                    <td className="text-brand-lift text-[0.9375rem]">{m.definition}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}

        {live && readAt ? (
          <p className="doc-p mt-4 text-[0.8125rem] text-brand-lift">
            This page read the ledger at <time dateTime={readAt}>{readAt}</time>. The JSON at{" "}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a href="/api/v1/observatory/state" className="doc-link">
              /api/v1/observatory/state
            </a>{" "}
            names the same figures and carries <code>retrievedAt</code> for when that response was assembled.
          </p>
        ) : null}

        <h2 className="sec-head">
          <span className="sec-no">2.</span>
          <span>By chain</span>
        </h2>
        {/* l1.byChain covers every chain an L1 attempt ran on and sums to the l1 totals. */}
        <p className="doc-p">{STATISTICS_DEFINITIONS.byChain}</p>
        {!live || rows.length === 0 ? (
          <p className="doc-p">No chain rows in this read.</p>
        ) : (
          <TableScroll label="L1 purchases by chain">
            <table className="fact-table">
              <caption className="sr-only">L1 purchases by chain</caption>
              <thead>
                <tr>
                  <th scope="col">Chain</th>
                  <th scope="col" className="num">
                    attempts
                  </th>
                  <th scope="col" className="num">
                    settled
                  </th>
                  <th scope="col" className="num">
                    delivered
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.chain}>
                    <td className="text-brand">
                      <span className="block max-w-[9rem] truncate sm:max-w-none" title={c.network || c.chain}>
                        {c.label || publicChainLabel(c.chain)}
                      </span>
                    </td>
                    <td className="num">{fmt(c.attempts)}</td>
                    <td className="num">{fmt(c.settled)}</td>
                    <td className="num">{fmt(c.delivered)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}

        <AeoFaqBlock faq={faq} sectionNo={3} />

        <p className="doc-p mt-8">
          Source:{" "}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a href="/api/v1/observatory/state" className="doc-link">
            /api/v1/observatory/state
          </a>{" "}
          ({DATA_LICENSE_URL}). Methodology:{" "}
          <Link href="/observatory/methodology" className="doc-link">
            observatory methodology
          </Link>
          . Chain guides:{" "}
          <Link href="/x402/chains" className="doc-link">
            x402 and MPP payments by chain
          </Link>
          . Monthly report:{" "}
          <Link href="/x402/report/2026-11" className="doc-link">
            State of x402
          </Link>
          . Delivery after payment in November 2026:{" "}
          <Link href="/blog/do-x402-sellers-deliver-after-payment-2026-11" className="doc-link">
            Do x402 sellers deliver after they are paid?
          </Link>
          . Listed price vs live 402 on the CDP Bazaar:{" "}
          <Link href="/x402/bazaar-price-drift" className="doc-link">
            CDP Bazaar listed price vs live x402 price
          </Link>
          . Seller disputes and vet402&apos;s decisions:{" "}
          <Link href="/x402/seller-disputes" className="doc-link">
            x402 seller disputes
          </Link>
          .{" "}
          {live && readAt
            ? citeAs("observatory", `${SITE_URL}/api/v1/observatory/state`, readAt)
            : citeAs("observatory", `${SITE_URL}/api/v1/observatory/state`)}
        </p>
      </article>
    </main>
  );
}
