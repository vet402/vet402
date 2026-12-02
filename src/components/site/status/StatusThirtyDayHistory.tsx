import Link from "next/link";
import { TableScroll } from "@/components/site/TableScroll";
import { getStatusHistoryDaysCached } from "@/lib/health/status-cached-reads";
import { rollupSevenDaySamples, sevenUtcDaysEndingYesterday } from "@/lib/health/snapshot";
import { formatPct1 } from "@/lib/util/pct";

function VerdictWord({ ok, degraded, error }: { ok: number; degraded: number; error: number }) {
  if (error > 0) return <span className="text-block-ink font-semibold">error</span>;
  if (degraded > 0) return <span className="text-warn-ink">degraded</span>;
  if (ok > 0) return <span className="text-brand-deep">ok</span>;
  return <span className="text-brand-lift">no observations</span>;
}

function fmtDay(date: string): string {
  return date;
}

/** Section 3 body: 30-day table and 7-day roll-up. Not on the TTFB path. */
export async function StatusThirtyDayHistory({ renderedAt }: { renderedAt: Date }) {
  const { days, readAt, unreadable } = await getStatusHistoryDaysCached(30);
  const daysNewestFirst = [...days].reverse();
  const sevenDayWindow = sevenUtcDaysEndingYesterday(renderedAt);
  const sevenDay = rollupSevenDaySamples(days, sevenDayWindow);
  const sevenDayPct = formatPct1(sevenDay.degraded, sevenDay.total);

  if (unreadable) {
    return (
      <p className="doc-p text-brand-lift">
        The history could not be read when this page was built. It will reappear once the database answers
        again. Nothing here is assumed in the meantime.
      </p>
    );
  }

  if (daysNewestFirst.length === 0) {
    return (
      <p className="doc-p text-brand-lift">
        No samples in the last 30 days. Traffic drives the sampling, so a quiet window can be empty here
        even when nothing is wrong. See{" "}
        <Link href="/observatory/methodology" className="underline">
          the methodology
        </Link>{" "}
        for what this page can and cannot claim.
      </p>
    );
  }

  return (
    <>
      <p className="doc-p text-brand-lift">Daily rows read {readAt.slice(0, 16).replace("T", " ")} UTC.</p>
      <p className="doc-p">
        Last 7 days: {sevenDay.degraded} of {sevenDay.total} samples degraded ({sevenDayPct}), {sevenDay.error}{" "}
        errors.
      </p>
      <TableScroll label="Daily status samples over the last 30 days">
        <table className="fact-table">
          <caption className="sr-only">Daily status samples over the last 30 days</caption>
          <thead>
            <tr>
              <th scope="col">Day</th>
              <th scope="col">Worst observed</th>
              <th scope="col" className="num">
                Samples
              </th>
              <th scope="col" className="num">
                ok
              </th>
              <th scope="col" className="num">
                degraded
              </th>
              <th scope="col" className="num">
                error
              </th>
              <th scope="col">Cause</th>
            </tr>
          </thead>
          <tbody>
            {daysNewestFirst.map((d) => (
              <tr key={d.date}>
                <td className="whitespace-nowrap">{fmtDay(d.date)}</td>
                <td>
                  <VerdictWord ok={d.ok} degraded={d.degraded} error={d.error} />
                </td>
                <td className="num">{d.total}</td>
                <td className="num">{d.ok}</td>
                <td className="num">{d.degraded}</td>
                <td className="num">{d.error}</td>
                <td>
                  {d.degraded > 0 ? (
                    d.causes.length > 0 ? (
                      d.causes.join(", ")
                    ) : (
                      <span className="text-brand-lift" aria-hidden="true">
                        -
                      </span>
                    )
                  ) : (
                    <span className="text-brand-lift" aria-hidden="true">
                      -
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
    </>
  );
}