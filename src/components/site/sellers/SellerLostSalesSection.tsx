import Link from "next/link";
import {
  LOST_SALES_WINDOW_DAYS,
  lostSaleRecordPath,
  type LostSaleLatest,
  type LostSaleListing,
  type SellerLostSales,
} from "@/lib/sellers/lost-sales";

export const LOST_SALES_HEADING = `Purchases vet402 tried to make in the last ${LOST_SALES_WINDOW_DAYS} days that this host did not complete`;

export const NOT_COUNTED_AGAINST_YOU = "Not counted against you";

export const LOST_SALES_UNREADABLE = "This list could not be read. Please reload in a minute.";

function fmtUtc(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
}

function RecordList({ listings, latest }: { listings: readonly LostSaleListing[]; latest: LostSaleLatest }) {
  return (
    <>
      <ul className="doc-p list-disc pl-5">
        {listings.map((l) => (
          <li key={l.endpointId}>
            <Link href={lostSaleRecordPath(l.endpointId)} className="underline [overflow-wrap:anywhere]">
              {l.resourceKey}
            </Link>
            {l.count > 1 ? ` (${l.count})` : null}
          </li>
        ))}
      </ul>
      <p className="doc-p">
        Latest example:{" "}
        <Link href={lostSaleRecordPath(latest.endpointId, latest.attemptedAt)} className="underline">
          {fmtUtc(latest.attemptedAt)}
        </Link>
      </p>
    </>
  );
}

export function SellerLostSalesSection({
  report,
  unreadable = false,
}: {
  report: SellerLostSales | null;
  unreadable?: boolean;
}) {
  if (unreadable) {
    return (
      <section aria-labelledby="lost-sales-30d">
        <h2 id="lost-sales-30d" className="sec-head">
          <span>Purchases vet402 tried to make in the last {LOST_SALES_WINDOW_DAYS} days</span>
        </h2>
        <p className="doc-p">{LOST_SALES_UNREADABLE}</p>
      </section>
    );
  }
  const categories = report?.categories ?? [];
  const notes = report?.notCounted ?? [];
  if (!report || (categories.length === 0 && notes.length === 0)) return null;
  return (
    <>
      {categories.length > 0 ? (
        <section aria-labelledby="lost-sales-30d">
          <h2 id="lost-sales-30d" className="sec-head">
            <span>{LOST_SALES_HEADING}</span>
          </h2>
          <p className="doc-p">
            Read from the database {fmtUtc(report.fetchedAt)}. Each count is the number of purchase rows in that window whose
            record supports the change under it. Rows whose record does not support a change on this host are left off this
            list.
          </p>
          {categories.map((c) => (
            <div key={c.kind}>
              <h3 className="sec-head">
                <span>
                  {c.label}: {c.count}
                </span>
              </h3>
              <p className="doc-p">
                <strong>What to change:</strong> {c.fix}
              </p>
              <RecordList listings={c.listings} latest={c.latest} />
            </div>
          ))}
        </section>
      ) : null}
      {notes.length > 0 ? (
        <section aria-labelledby="lost-sales-not-counted">
          <h2 id="lost-sales-not-counted" className="sec-head">
            <span>{NOT_COUNTED_AGAINST_YOU}</span>
          </h2>
          {categories.length === 0 ? <p className="doc-p">Read from the database {fmtUtc(report.fetchedAt)}.</p> : null}
          {notes.map((c) => (
            <div key={c.kind}>
              <h3 className="sec-head">
                <span>
                  {c.note}: {c.count}
                </span>
              </h3>
              <RecordList listings={c.listings} latest={c.latest} />
            </div>
          ))}
        </section>
      ) : null}
    </>
  );
}
