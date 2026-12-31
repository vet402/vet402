import Link from "next/link";
import { TableScroll } from "@/components/site/TableScroll";
import {
  DELIVERY_RESULTS_API_PATH,
  DELIVERY_RESULTS_CHECK_LINK,
  DELIVERY_RESULTS_TITLE,
} from "@/lib/delivery/delivery-results-copy";
import {
  DELIVERY_RESULTS_LATENCY_MS_NOTE,
  DELIVERY_RESULTS_MIN_HOST_ATTEMPTS,
  chainNames,
  deliveryResultsPeriodText,
  deliveryResultsRateNote,
  formatDeliveryRatePct,
  type DeliveryResults,
} from "@/lib/delivery/delivery-results";
import { sellerPath } from "@/components/site/sellers/SellersViews";

function fmt(n: number): string {
  return n.toLocaleString("en-US");
}

const HOST_HEAD = [
  "Host",
  "Rate",
  "Paid attempts",
  "Delivered",
  "Median latency (ms)",
  "Latency samples",
  "L2 match",
  "L2 compared",
  "Last purchase",
  "Chains",
] as const;

function fmtLatency(n: number | null): string {
  return n === null ? "-" : fmt(n);
}

export function DeliveryResultsBody({ data }: { data: DeliveryResults }) {
  const b = data.hosts_below_threshold;
  const low = data.hosts_below_named_rate;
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
            Updated each Monday UTC
          </span>
        </div>
      </div>

      <h1 className="page-title mt-8">{DELIVERY_RESULTS_TITLE}</h1>
      <p className="doc-p text-brand-deep font-medium">{data.lead}</p>
      <p className="doc-p">
        Period: {deliveryResultsPeriodText(data)}. JSON:{" "}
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
        <p className="doc-p">{deliveryResultsRateNote(data.result_unseen)}</p>
        <p className="doc-p">{DELIVERY_RESULTS_LATENCY_MS_NOTE}</p>
      </section>

      <section className="space-y-3">
        <h2 className="sec-head">
          <span className="sec-no">2.</span>
          <span>
            Hosts with {DELIVERY_RESULTS_MIN_HOST_ATTEMPTS}+ paid attempts and content back in {data.named_min_rate_pct}% or more
          </span>
        </h2>
        <p className="doc-p">{data.below_threshold_note}</p>
        <TableScroll label="Hosts by delivery rate">
          <table className="fact-table">
            <caption className="sr-only">Hosts by delivery rate</caption>
            <thead>
              <tr>
                {HOST_HEAD.map((h, i) => (
                  <th key={h} scope="col" className={i === 0 || i === 9 ? undefined : "num"}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.hosts.map((h) => (
                <tr key={h.host}>
                  <td>
                    <Link href={sellerPath(h.host)} className="underline inline-block py-3 min-h-11 min-w-11">
                      {h.host}
                    </Link>
                  </td>
                  <td className="num">{formatDeliveryRatePct(h.delivery_rate_pct)}</td>
                  <td className="num">{fmt(h.paid_attempts)}</td>
                  <td className="num">{fmt(h.delivered)}</td>
                  <td className="num">{fmtLatency(h.paid_latency_median_ms)}</td>
                  <td className="num">{fmt(h.paid_latency_sample_count)}</td>
                  <td className="num">{fmt(h.l2_schema_match_count)}</td>
                  <td className="num">{fmt(h.l2_schema_compared_count)}</td>
                  <td className="num">{h.last_purchase_at ? <time dateTime={h.last_purchase_at}>{h.last_purchase_at}</time> : "-"}</td>
                  <td>{chainNames(h.chains)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
        <p className="doc-p">
          Hosts with fewer than {DELIVERY_RESULTS_MIN_HOST_ATTEMPTS} paid attempts: {fmt(b.host_count)}. Their paid attempts: {fmt(b.paid_attempts)}, delivered: {fmt(b.delivered)}.
        </p>
        <p className="doc-p">
          Hosts with {DELIVERY_RESULTS_MIN_HOST_ATTEMPTS}+ paid attempts and a rate under {data.named_min_rate_pct}%, counted here without names:{" "}
          {fmt(low.host_count)}. Their paid attempts: {fmt(low.paid_attempts)}, delivered: {fmt(low.delivered)}. {data.hosts_not_named_reason}
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="sec-head">
          <span className="sec-no">3.</span>
          <span>Before you pay</span>
        </h2>
        <p className="doc-p">
          <Link href={DELIVERY_RESULTS_CHECK_LINK} className="underline min-h-11 min-w-11 inline-flex items-center">
            /api/v1/check?url=
          </Link>{" "}
          reads vet402&apos;s record for one seller URL.
        </p>
      </section>

    </>
  );
}