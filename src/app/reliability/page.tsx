import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { TableScroll } from "@/components/site/TableScroll";
import { pageMetadata, breadcrumbJsonLd, DATA_LICENSE_URL } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { MEASUREMENT_FOOTER } from "@/lib/badge/trust-badge";
import {
  getReliabilityReportCached,
  RELIABILITY_REFRESH_SECONDS,
  RELIABILITY_WINDOW_DAYS,
  type ReliabilityReportOk,
} from "@/lib/reliability/report";
import { publicChainLabel } from "@/lib/observatory/chains";

const PATH = "/reliability";

const PAGE_TITLE = "L1 reliability: last 30 days of real purchases";
const PAGE_DESCRIPTION =
  "Aggregate counts from vet402's real L1 purchases in the last 30 days. Same definitions as observatory state, with no seller names.";

export const metadata: Metadata = pageMetadata({
  title: PAGE_TITLE,
  description: PAGE_DESCRIPTION,
  path: PATH,
  perRouteOgImage: true,
});

export const revalidate = 600;

function fmt(n: number): string {
  return n.toLocaleString("en-US");
}

function formatUnits(units: string): string {
  try {
    const v = BigInt(units);
    const whole = v / 1_000_000n;
    const frac = (v % 1_000_000n).toString().padStart(6, "0");
    return `${whole.toLocaleString("en-US")}.${frac} USDC (6-decimal units)`;
  } catch {
    return units;
  }
}

function CountsTable({ rows, label }: { rows: { name: string; value: number }[]; label: string }) {
  return (
    <TableScroll label={label}>
      <table className="fact-table">
        <caption className="sr-only">{label}</caption>
        <thead>
          <tr>
            <th scope="col">Measure</th>
            <th scope="col">Count</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name}>
              <th scope="row">{r.name}</th>
              <td className="tabular-nums">{fmt(r.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroll>
  );
}

function reportTables(report: ReliabilityReportOk) {
  const totals = [
    { name: "Attempts", value: report.totals.attempts },
    { name: "Settled", value: report.totals.settled },
    { name: "Delivered", value: report.totals.delivered },
    { name: "Settled but not delivered", value: report.totals.settledNotDelivered },
    { name: "Inconclusive", value: report.totals.inconclusive },
    { name: "Inconclusive (settled)", value: report.totals.inconclusiveSettled },
  ];
  return { totals };
}

export default async function ReliabilityPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const report = await getReliabilityReportCached();
  const live = report.status === "ok";
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "L1 reliability", path: PATH },
  ]);

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet space-y-8 text-[0.84375rem] text-brand">
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }} />

        <div className="page-meta">
          <div className="page-meta-col">
            <span>Page: reliability</span>
            {live ? (
              <span>
                Computed: <time dateTime={report.computedAt}>{report.computedAt}</time>
              </span>
            ) : (
              <span>Report unavailable</span>
            )}
          </div>
          <div className="page-meta-col">
            <span>vet402</span>
            <span>
              Window: {RELIABILITY_WINDOW_DAYS} days ({live ? report.windowStart : "n/a"} to{" "}
              {live ? report.windowEnd : "n/a"})
            </span>
            <span>Refresh cadence: {RELIABILITY_REFRESH_SECONDS / 3600} hours</span>
          </div>
        </div>

        <div>
          <h1 className="page-title mt-8">{PAGE_TITLE}</h1>
        </div>

        <p className="doc-p">
          vet402 publishes aggregate L1 purchase outcomes for the trailing {RELIABILITY_WINDOW_DAYS} days. Counts use the
          same SQL predicates as <code className="text-brand-deep">l1</code> on{" "}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- JSON API, not a page (link-api-prefetch test) */}
          <a href="/api/v1/observatory/state" className="doc-link">
            /api/v1/observatory/state
          </a>
          . This is a {MEASUREMENT_FOOTER}. No seller is named on this page.
        </p>

        {!live ? (
          <p className="doc-p">The database could not be read for this rendering, so no counts are shown.</p>
        ) : (
          <>
            <section className="space-y-2">
              <h2 className="sec-head">Totals</h2>
              <CountsTable rows={reportTables(report).totals} label="L1 totals for the window" />
            </section>

            <section className="space-y-2">
              <h2 className="sec-head">By chain</h2>
              <TableScroll label="L1 counts by chain">
                <table className="fact-table">
                  <caption className="sr-only">L1 counts by chain</caption>
                  <thead>
                    <tr>
                      <th scope="col">Chain</th>
                      <th scope="col">Attempts</th>
                      <th scope="col">Settled</th>
                      <th scope="col">Delivered</th>
                      <th scope="col">Settled but not delivered</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.byChain.map((row) => (
                      <tr key={row.network}>
                        <th scope="row">{publicChainLabel(row.label || row.network)}</th>
                        <td className="tabular-nums">{fmt(row.attempts)}</td>
                        <td className="tabular-nums">{fmt(row.settled)}</td>
                        <td className="tabular-nums">{fmt(row.delivered)}</td>
                        <td className="tabular-nums">{fmt(row.settledNotDelivered)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            </section>

            <section className="space-y-2">
              <h2 className="sec-head">Refunds to the vet402 Base payer wallet</h2>
              <p className="doc-p">
                The refund index reads Base (eip155:8453). vet402 does not refund purchases itself. These rows count
                USDC sent back to the vet402 payer wallet from a payTo vet402 paid.
              </p>
              {report.refunds ? (
                <CountsTable
                  label="Refund index in the window"
                  rows={[
                    { name: "Refund transfers", value: report.refunds.refundTransfers },
                  ]}
                />
              ) : (
                <p className="doc-p">{report.refundsNote ?? "Refund index not available."}</p>
              )}
              {report.refunds ? (
                <p className="doc-p">
                  Refunded (sum): {formatUnits(report.refunds.refundedUnits)}. The refund index has read Base through{" "}
                  {report.refunds.readThrough ? (
                    <time dateTime={report.refunds.readThrough}>{report.refunds.readThrough}</time>
                  ) : (
                    "an unknown time"
                  )}
                  .
                </p>
              ) : null}
            </section>

            <section className="space-y-2">
              <h2 className="sec-head">By tier</h2>
              <p className="doc-p">{report.byTierNote}</p>
            </section>

            <section className="space-y-2">
              <h2 className="sec-head">Definitions</h2>
              <ul className="list-disc space-y-1 pl-5 doc-p">
                {Object.entries(report.definitions).map(([key, text]) => (
                  <li key={key}>
                    <span className="font-medium text-brand-deep">{key}</span>: {text}
                  </li>
                ))}
              </ul>
            </section>

            <section className="space-y-2">
              <h2 className="sec-head">Machine-readable API</h2>
              <p className="doc-p">
                JSON at{" "}
                {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- JSON API, not a page (link-api-prefetch test) */}
                <a href="/api/v1/reliability" className="doc-link">
                  /api/v1/reliability
                </a>{" "}
                (CC-BY-4.0, {DATA_LICENSE_URL}). Responses are signed (Ed25519 over JCS). How to verify:{" "}
                <a
                  href="https://github.com/vet402/vet402/blob/main/docs/response-signatures.md"
                  className="doc-link"
                  rel="noopener noreferrer"
                >
                  response signatures
                </a>
                .
              </p>
              <p className="doc-p text-brand-lift">
                Next refresh by: <time dateTime={report.nextRefreshBy}>{report.nextRefreshBy}</time>
              </p>
            </section>
          </>
        )}
      </article>
    </main>
  );
}