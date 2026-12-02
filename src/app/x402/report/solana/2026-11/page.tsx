import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { headers } from "next/headers";
import { TableScroll } from "@/components/site/TableScroll";
import { articleJsonLd, breadcrumbJsonLd, datasetJsonLd, pageMetadata } from "@/lib/seo";
import {
  SOLANA_REPORT_REPRODUCE_SCRIPT_URL,
  deliveryRateExcludingInconclusive4xxPct,
  deliveryRatePct,
  getSolanaReport,
  solanaReportPath,
  solanaReportProblems,
  type SolanaReportCounts,
  type SolanaReportData,
  type SolanaReportNotEstablishedDetail,
} from "@/lib/reports/solana-delivery-report";
import { safeJsonLd } from "@/lib/util/json-ld";

// 2026-11-30: Solana x402 delivery report #1. Every figure comes from content/reports/solana-2026-11.json.
// status "draft" = noindex, out of the sitemap, with a visible draft line. status "final" = indexable.

const MONTH = "2026-11";
const TITLE = "Solana x402 delivery report #1: November 2026";

function loadData(): SolanaReportData {
  const d = getSolanaReport(MONTH);
  if (!d) throw new Error(`no Solana report data for ${MONTH}`);
  const problems = solanaReportProblems(d);
  if (problems.length > 0) throw new Error(`Solana report ${MONTH}: ${problems.join(", ")}`);
  return d;
}

const n = (v: number) => v.toLocaleString("en-US");
const pct = (c: SolanaReportCounts) => deliveryRatePct(c).toFixed(1);

function utcLabel(iso: string): string {
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

function description(d: SolanaReportData): string {
  const m = d.monthFigures;
  return `In November 2026, ${n(m.delivered)} of the ${n(m.settled)} Solana x402 calls vet402 paid for came back with content (${pct(m)} percent). Rows, SHA-256 and steps to recount them.`;
}

export function generateMetadata(): Metadata {
  const d = loadData();
  return pageMetadata({
    title: TITLE,
    description: description(d),
    path: solanaReportPath(MONTH),
    ogType: "article",
    ...(d.published ? { publishedTime: d.published, modifiedTime: d.published } : {}),
    noindex: d.status !== "final",
  });
}

function CountsTable({
  label,
  c,
  notEstablished,
}: {
  label: string;
  c: SolanaReportCounts;
  notEstablished?: SolanaReportNotEstablishedDetail;
}) {
  const rows: [string, string][] = [
    ["Settled on Solana (denominator)", n(c.settled)],
    ["Delivered (content returned)", n(c.delivered)],
    ["Delivery rate", `${pct(c)}%`],
    ["HTTP 4xx after payment", n(c.http4xxAfterPayment)],
    ["No HTTP response", n(c.noHttpResponse)],
    ["Other outcomes (5xx, 202 accepted, or an empty body)", n(c.other)],
    ...(notEstablished
      ? ([
          ["Not established (delivery column)", n(notEstablished.notEstablished)],
          ["Of those, delivery_reason settled_4xx", n(notEstablished.settled4xx)],
          ["Of those, delivery_reason no_http_status", n(notEstablished.noHttpStatus)],
          ["Settled excluding inconclusive 4xx (alternate denominator)", n(notEstablished.settledExcludingInconclusive4xx)],
          [
            "Delivery rate with that denominator",
            `${deliveryRateExcludingInconclusive4xxPct(c, notEstablished.settled4xx).toFixed(1)}%`,
          ],
        ] as [string, string][])
      : []),
    ["Endpoints with a settled call", n(c.endpointsSettled)],
    ["Endpoints that delivered at least once", n(c.endpointsDelivered)],
  ];
  return (
    <TableScroll label={label}>
      <table className="fact-table">
        <thead>
          <tr>
            <th scope="col">Metric</th>
            <th scope="col">Value</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k}>
              <td>{k}</td>
              <td className="num" data-metric={k}>
                {v}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroll>
  );
}

export default async function SolanaDeliveryReportPage() {
  const d = loadData();
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const path = solanaReportPath(MONTH);
  const m = d.monthFigures;
  const t = d.runningTotals;
  const frozen = d.source.kind === "frozen";
  const windowLabel = `[${d.periodStart.slice(0, 16)}, ${d.periodEndExclusive.slice(0, 16)})`;
  const recount = frozen
    ? `python3 reproduce-solana-month.py ${MONTH}`
    : `python3 reproduce-solana-month.py ${MONTH} --live`;

  const sourceRows: [string, ReactNode][] = [
    [
      frozen ? "Frozen month CSV (no header row)" : "Month rows (live export, cut to the UTC window)",
      <a key="csv" href={d.source.csvUrl} className="doc-link">
        {d.source.csvUrl}
      </a>,
    ],
    ...(frozen
      ? ([
          [
            "Frozen summary",
            <a key="meta" href={`https://vet402.com/api/v1/reports/${MONTH}.json`} className="doc-link">
              {`https://vet402.com/api/v1/reports/${MONTH}.json`}
            </a>,
          ],
        ] as [string, ReactNode][])
      : []),
    [frozen ? "Frozen at" : "Retrieved at", utcLabel(frozen ? (d.source.frozenAt ?? d.source.retrievedAt) : d.source.retrievedAt)],
    ...(frozen && d.source.rowCount !== null
      ? ([["Rows in the frozen month (all chains)", n(d.source.rowCount)]] as [string, ReactNode][])
      : []),
    ...(d.source.contentSha256
      ? ([["SHA-256 of the frozen CSV body", <code key="sha">{d.source.contentSha256}</code>]] as [string, ReactNode][])
      : []),
    ["SHA-256 of the Solana rows", <code key="sol">{d.source.solanaRowsSha256}</code>],
    ...(d.source.deliveryCsvUrl
      ? ([
          [
            "Delivery column",
            <span key="dl">
              <a href={d.source.deliveryCsvUrl} className="doc-link">
                {d.source.deliveryCsvUrl}
              </a>
              {d.source.deliveryRetrievedAt ? `, retrieved ${utcLabel(d.source.deliveryRetrievedAt)}` : null}
            </span>,
          ],
        ] as [string, ReactNode][])
      : ([["Delivery column", "Inside the frozen CSV (delivery)"]] as [string, ReactNode][])),
    [
      "Running totals",
      <span key="rt">
        <a href="https://vet402.com/api/v1/observatory/export.csv?days=366" className="doc-link">
          export.csv?days=366
        </a>
        , retrieved {utcLabel(t.asOf)}
      </span>,
    ],
    [
      "Corrections",
      <Link key="corr" href="/corrections" className="doc-link">
        vet402.com/corrections
      </Link>,
    ],
    ["License", "CC BY 4.0"],
  ];

  const article = articleJsonLd({
    headline: TITLE,
    description: description(d),
    path,
    datePublished: d.published ?? d.source.retrievedAt.slice(0, 10),
  });
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "x402", path: "/x402" },
    { name: "State of x402: November 2026", path: "/x402/report/2026-11" },
    { name: TITLE, path },
  ]);
  const dataset = datasetJsonLd({
    name: `vet402 Solana x402 deliveries, ${MONTH}`,
    citeName: `Solana x402 delivery report ${MONTH}`,
    description: `Settled Solana x402 calls vet402 paid for in the UTC window ${windowLabel}, and how many came back with content.`,
    path,
    citeUrl: d.source.csvUrl,
    temporalCoverage: `${d.periodStart}/${d.periodEndExclusive}`,
    dateModified: d.published ?? undefined,
    retrievedAt: (d.source.frozenAt ?? d.source.retrievedAt).slice(0, 10),
    measurementTechnique:
      "vet402 buys public x402 endpoints with its own wallet on Solana, records what came back over HTTP, then re-reads the settlement on chain. On the 1st of the next month the rows of the closed UTC month are frozen and hashed.",
    variableMeasured: [
      "settled on Solana",
      "delivered (content returned)",
      "HTTP 4xx after payment",
      "no HTTP response",
      "endpoints with a settled call",
    ],
    keywords: ["x402", "Solana", "agent payments", "delivery rate", "SHA-256"],
    distribution: [{ name: "Month rows (CSV)", encodingFormat: "text/csv", contentUrl: d.source.csvUrl }],
  });

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet" data-report-status={d.status}>
        {d.status === "final" ? (
          <>
            <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(article) }} />
            <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(dataset) }} />
          </>
        ) : null}
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }} />

        <div className="page-meta">
          <div className="page-meta-col">
            <span>{d.status === "final" ? "Monthly report" : "Draft"}</span>
          </div>
          <div className="page-meta-col">
            <span>Sen</span>
            <span>vet402</span>
            <span>{d.published ?? d.source.retrievedAt.slice(0, 10)}</span>
          </div>
        </div>

        {d.status === "draft" ? (
          <p className="doc-note mt-4" data-draft-notice>
            Draft. The month is not frozen yet. Figures are from the live export retrieved at {utcLabel(d.source.retrievedAt)}{" "}
            and are rebuilt from the frozen file before publication.
          </p>
        ) : null}

        <h1 className="page-title mt-8">{TITLE}</h1>

        <p className="doc-p mt-4">
          <strong>
            In November 2026, {n(m.delivered)} of the {n(m.settled)} Solana x402 calls vet402 paid for came back with
            content ({pct(m)}%).
          </strong>
        </p>
        <p className="doc-p">
          These figures are the settled calls in vet402&apos;s own record. vet402 buys public endpoints with its own wallet
          on Solana (network <code>{d.network}</code> in the CSV), records what came back, and publishes every row, so an
          agent or a builder can read that record before paying, through the free check at{" "}
          <Link href="/x402/check-a-seller" className="doc-link">
            /x402/check-a-seller
          </Link>
          .
        </p>
        <p className="doc-p" data-denominator>
          Denominator: the {n(m.settled)} calls vet402 paid for on Solana that settled in the UTC window {windowLabel}.
          Calls that did not settle are not in it.
        </p>
        <p className="doc-p">
          This is a measurement of what came back to vet402, not a guarantee of how any endpoint answers the next call.
        </p>

        <h2 className="sec-head mt-8">
          <span>Where the numbers come from</span>
        </h2>
        <TableScroll label="Sources">
          <table className="fact-table">
            <thead>
              <tr>
                <th scope="col">Item</th>
                <th scope="col">Value</th>
              </tr>
            </thead>
            <tbody>
              {sourceRows.map(([k, v]) => (
                <tr key={k}>
                  <td>{k}</td>
                  <td>{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>

        <h2 className="sec-head mt-8">
          <span>November 2026 in numbers</span>
        </h2>
        <p className="doc-p">UTC window {windowLabel}.</p>
        <CountsTable label="November 2026 on Solana" c={m} notEstablished={d.monthNotEstablished} />
        {d.monthNotEstablished ? (
          <p className="doc-p" data-inconclusive-4xx-note>
            The {n(d.monthNotEstablished.settled4xx)} rows whose delivery is <code>not_established</code> with reason{" "}
            <code>settled_4xx</code> are the same rows counted as HTTP 4xx after payment above. After payment the endpoint
            answered with an HTTP 4xx. That pattern is held as <code>inconclusive</code> in{" "}
            <Link href="/observatory/methodology" className="doc-link">
              vet402&apos;s methodology
            </Link>
            ,             because the 4xx can come from how vet402 formed the request (no POST body, an empty body, or test values in the
            path) rather than from the seller failing to return content. vet402 does not count those rows as seller
            non-delivery. The headline rate and the alternate rate in the table (delivered over settled minus those{" "}
            {n(d.monthNotEstablished.settled4xx)} rows) both come from the figures above.
          </p>
        ) : null}

        <h2 className="sec-head mt-8">
          <span>Running totals</span>
        </h2>
        <p className="doc-p">As of {utcLabel(t.asOf)}. These move as vet402 keeps buying.</p>
        <CountsTable label="Running totals on Solana" c={t} />

        <h2 className="sec-head mt-8">
          <span>What builders can do with this</span>
        </h2>
        <ul className="doc-p list-disc space-y-2 pl-5">
          <li>
            HTTP 4xx after payment: the call was charged, then the endpoint returned an HTTP 4xx. A seller can validate the request
            before asking for payment. An agent can call the free check first and skip an endpoint whose recent paid calls
            end in 4xx.
          </li>
          <li>
            No HTTP response: the payment settled and the row has no HTTP status. An agent can set a spending limit per
            endpoint and prefer endpoints with a recent delivered call.
          </li>
          <li>
            No record yet: for an endpoint with no paid call on record, an agent can start with the smallest payment it
            accepts and read the result in the next report.
          </li>
        </ul>
        <p className="doc-p">The report counts calls by outcome, and the rows behind each figure are in the public CSV files above. No seller is named in this report.</p>

        <h2 className="sec-head mt-8">
          <span>Check the numbers yourself</span>
        </h2>
        <p className="doc-p">
          One script recounts the figures on this page from the public files. It sends GET requests, needs no key and runs
          on the Python standard library:{" "}
          <a href={SOLANA_REPORT_REPRODUCE_SCRIPT_URL} className="doc-link">
            reproduce-solana-month.py
          </a>
          .
        </p>
        <pre className="doc-p overflow-x-auto border border-hair p-3 text-sm">
          <code>{`curl -sLO "https://raw.githubusercontent.com/vet402/vet402/main/scripts/reports/reproduce-solana-month.py"
${recount}`}</code>
        </pre>
        {frozen ? (
          <>
            <p className="doc-p">To check the frozen file by hand, compare its SHA-256 with the value above.</p>
            <pre className="doc-p overflow-x-auto border border-hair p-3 text-sm">
              <code>{`curl -sL -o month.csv "${d.source.csvUrl}"
shasum -a 256 month.csv`}</code>
            </pre>
          </>
        ) : (
          <p className="doc-p">
            Until the month is frozen, rows can still be added or corrected, so counts match the table at the retrieval time
            above and can differ later.
          </p>
        )}

        <h2 className="sec-head mt-8">
          <span>Method</span>
        </h2>
        <ul className="doc-p list-disc space-y-2 pl-5">
          <li>Settled: rows whose status is settled and whose network starts with solana.</li>
          <li>
            Delivered: settled rows whose delivery is delivered in delivery.csv. That is the same as an HTTP 2xx other than
            202 with a non-empty body.
          </li>
          <li>
            HTTP 4xx after payment, No HTTP response, Other outcomes: settled rows that were not delivered, split by
            http_status_paid (4xx, empty, anything else).
          </li>
          <li>Endpoints: distinct resource_key values among those rows.</li>
          <li>Running totals use export.csv?days=366 at the retrieval time above.</li>
        </ul>
        <p className="doc-p">
          All chains for the same month:{" "}
          <Link href="/reports/2026-11" className="doc-link">
            monthly ledger freeze 2026-11
          </Link>{" "}
          and{" "}
          <Link href="/x402/report/2026-11" className="doc-link">
            State of x402: November 2026
          </Link>
          . Solana sellers on record:{" "}
          <Link href="/x402/chains/solana" className="doc-link">
            /x402/chains/solana
          </Link>
          .
        </p>

        <p className="doc-p mt-8">
          <strong>vet402 publishes the next Solana report after the December freeze, with the same method and the same files.</strong>
        </p>
      </article>
    </main>
  );
}
