import Link from "next/link";
import { TableScroll } from "@/components/site/TableScroll";
import {
  DELIVERY_RESULTS_API_PATH,
  DELIVERY_RESULTS_CHECK_LINK,
  DELIVERY_RESULTS_PATH,
  DELIVERY_RESULTS_TITLE,
} from "@/lib/delivery/delivery-results-copy";
import {
  DELIVERY_RESULTS_MIN_HOST_ATTEMPTS,
  formatDeliveryRatePct,
  type DeliveryResults,
} from "@/lib/delivery/delivery-results";
import { sellerPath } from "@/components/site/sellers/SellersViews";

function fmt(n: number): string {
  return n.toLocaleString("en-US");
}

export function deliveryResultsHostTableRows(data: DeliveryResults): string[][] {
  return data.hosts.map((h) => [
    h.host,
    fmt(h.paid_attempts),
    fmt(h.delivered),
    formatDeliveryRatePct(h.delivery_rate_pct),
    h.chains.join(", "),
    h.record_url.replace(/^https:\/\/vet402\.com/, ""),
  ]);
}

const HOST_HEAD = ["Host", "Paid attempts", "Delivered", "Rate", "Chains", "Record"] as const;

export function DeliveryResultsBody({ data }: { data: DeliveryResults }) {
  const b = data.hosts_below_threshold;
  return (
    <>
      <div className="page-meta">
        <div className="page-meta-col">
          <span>Page: delivery-results</span>
          <span>
            Read <time dateTime={data.retrieved_at}>{data.retrieved_at}</time>
          </span>
        </div>
        <div className="page-meta-col">
          <span>vet402</span>
          <span>
            Window: {data.period_start} to {data.period_end} UTC
          </span>
        </div>
      </div>

      <h1 className="page-title mt-8">{DELIVERY_RESULTS_TITLE}</h1>
      <p className="doc-p text-brand-deep font-medium">{data.lead}</p>
      <p className="doc-p">
        Period {data.period_start} to {data.period_end} UTC (start inclusive, end exclusive). JSON:{" "}
        <Link href={DELIVERY_RESULTS_API_PATH} className="underline min-h-11 min-w-11 inline-flex items-center">
          {DELIVERY_RESULTS_API_PATH}
        </Link>
        .
      </p>

      <section className="space-y-3">
        <h2 className="sec-head">
          <span className="sec-no">1.</span>
          <span>Overall</span>
        </h2>
        <TableScroll label="Overall delivery counts">
          <table className="fact-table">
            <caption className="sr-only">Overall delivery counts</caption>
            <thead>
              <tr>
                <th scope="col" className="num">
                  Paid attempts
                </th>
                <th scope="col" className="num">
                  Delivered
                </th>
                <th scope="col" className="num">
                  Rate
                </th>
                <th scope="col" className="num">
                  Seller hosts
                </th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="num">{fmt(data.paid_attempts)}</td>
                <td className="num">{fmt(data.delivered)}</td>
                <td className="num">{formatDeliveryRatePct(data.delivery_rate_pct)}</td>
                <td className="num">{fmt(data.seller_host_count)}</td>
              </tr>
            </tbody>
          </table>
        </TableScroll>
      </section>

      <section className="space-y-3">
        <h2 className="sec-head">
          <span className="sec-no">2.</span>
          <span>
            Hosts with {DELIVERY_RESULTS_MIN_HOST_ATTEMPTS}+ paid attempts (named when delivery happened at least once, zero-delivery hosts omitted)
          </span>
        </h2>
        <p className="doc-p">{data.below_threshold_note}</p>
        <TableScroll label="Hosts by delivery rate">
          <table className="fact-table">
            <caption className="sr-only">Hosts by delivery rate</caption>
            <thead>
              <tr>
                {HOST_HEAD.map((h, i) => (
                  <th key={h} scope="col" className={i === 0 || i === 4 || i === 5 ? undefined : "num"}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.hosts.map((h) => (
                <tr key={h.host}>
                  <td>{h.host}</td>
                  <td className="num">{fmt(h.paid_attempts)}</td>
                  <td className="num">{fmt(h.delivered)}</td>
                  <td className="num">{formatDeliveryRatePct(h.delivery_rate_pct)}</td>
                  <td>{h.chains.join(", ")}</td>
                  <td>
                    <Link href={sellerPath(h.host)} className="underline min-h-11 inline-flex items-center">
                      Record
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
        <p className="doc-p">
          Below threshold: {fmt(b.host_count)} hosts, {fmt(b.paid_attempts)} paid attempts, {fmt(b.delivered)} delivered.
        </p>
        <p className="doc-p">
          Hosts with {DELIVERY_RESULTS_MIN_HOST_ATTEMPTS}+ paid attempts and zero deliveries (not named):{" "}
          {fmt(data.hosts_without_delivery_not_named)}. {data.hosts_without_delivery_reason}
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="sec-head">
          <span className="sec-no">3.</span>
          <span>Before you pay</span>
        </h2>
        <p className="doc-p">
          <Link href={DELIVERY_RESULTS_CHECK_LINK} className="underline min-h-11 min-w-11 inline-flex items-center">
            GET /api/v1/check?url=
          </Link>{" "}
          reads vet402&apos;s record for one seller URL.
        </p>
      </section>

      <p className="doc-p text-brand-muted">
        <Link href={DELIVERY_RESULTS_PATH} className="underline">
          {DELIVERY_RESULTS_PATH}
        </Link>
      </p>
    </>
  );
}