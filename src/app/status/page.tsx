import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { headers } from "next/headers";
import { pageMetadata, breadcrumbJsonLd } from "@/lib/seo";
import { STATUS_OG_DESCRIPTION, STATUS_OG_TITLE } from "@/lib/og/scored-route-og";
import { safeJsonLd } from "@/lib/util/json-ld";
import { TableScroll } from "@/components/site/TableScroll";
import { WideColumn } from "@/components/site/WideColumn";
import {
  currentVerdict,
  rollupSevenDaySamples,
  sevenUtcDaysEndingYesterday,
  STATUS_STALE_AFTER_MS,
  type CurrentVerdict,
} from "@/lib/health/snapshot";
import { formatPct1 } from "@/lib/util/pct";
import { type ChainFreshness } from "@/lib/health/chain-freshness";
import { getChainFreshnessCached, getStatusHistoryCached } from "@/lib/health/status-cached-reads";
import { CurrentIndexFreshness } from "@/components/site/status/CurrentIndexFreshness";

/**
 * /status — B5, 2026-08-15. The record of vet402's own uptime, published the
 * same way everything else on this site is: measured, not asserted.
 *
 * Nothing on a schedule WRITES these rows. Vercel Hobby silently breaks deploys
 * past one cron run a day (measured 2026-07-29), so instead of a schedule, GET
 * /api/health opportunistically writes a row (at most one per 5 minutes unless
 * the status changed). A quiet day therefore has few or zero rows — this page
 * says so rather than filling the gap with an assumed 100%, the same discipline
 * /observatory and /accuracy already hold to.
 *
 * ------------------------------------------------------------------
 * 2026-09-09 — this page used to say "sampled from real traffic, not a
 * fixed-interval monitor". That was wrong, and the correction matters more than
 * the error did.
 *
 * Nothing on a schedule writes the rows, but something on a schedule CALLS the
 * endpoint: scripts/smoke-production.sh requests /api/health twice per run, and
 * com.kizuna.vouch-uptime-monitor runs it on the hour and the half hour. Those
 * requests produce rows like any other.
 *
 * The consequence is not cosmetic, and it runs against us. The probes memoise
 * per running copy of the function (60s on the scoring probe, 60s + 10min
 * stale-while-revalidate on the payee probe, and the engine's own 5 minutes
 * underneath), so a caller arriving
 * every few seconds mostly reads a cached verdict. The half-hourly caller is
 * the one guaranteed to outlive all three layers and force a real measurement —
 * so it is over-represented among the rows that are NOT ok. Calling it "real
 * traffic" both misdescribed who was polling and quietly flattered the page.
 * ------------------------------------------------------------------
 */

export const metadata: Metadata = pageMetadata({
  title: STATUS_OG_TITLE,
  description: STATUS_OG_DESCRIPTION,
  path: "/status",
  perRouteOgImage: true,
});

export const dynamic = "force-dynamic";

function VerdictWord({ ok, degraded, error }: { ok: number; degraded: number; error: number }) {
  if (error > 0) return <span className="text-block-ink font-semibold">error</span>;
  if (degraded > 0) return <span className="text-warn-ink">degraded</span>;
  if (ok > 0) return <span className="text-brand-deep">ok</span>;
  return <span className="text-brand-lift">no observations</span>;
}

function fmtAge(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h ${min % 60} min`;
  return `${Math.floor(h / 24)} days`;
}

/**
 * 2026-09-29 監査4周目: 見出しの「Current」は最後の行の status をそのまま出していた。
 * DB 不通のあいだ /api/health は行を書けず（503 で終わる）、この頁は ISR で直前の ok を
 * 出し続けた。古い行は「今」ではない——45 分を超えたら ok と言わず stale と書く。
 */
function headWord(v: CurrentVerdict): string {
  if (v.kind === "fresh") return v.status;
  if (v.kind === "stale") return "stale";
  if (v.kind === "unreadable") return "unknown";
  return "not yet observed";
}

function fmtSeconds(s: number): string {
  if (s < 120) return `${Math.round(s)} s`;
  if (s < 7_200) return `${Math.round(s / 60)} min`;
  if (s < 172_800) return `${(s / 3_600).toFixed(1)} h`;
  return `${(s / 86_400).toFixed(1)} days`;
}

function fmtInterval(ms: number | null): string {
  if (ms === null) return "\u2014";
  return ms < 1_000 ? `${Math.round(ms)} ms` : `${(ms / 1_000).toFixed(ms < 10_000 ? 2 : 1)} s`;
}

function IntervalCell({ row }: { row: ChainFreshness }) {
  if (row.expectedMsPerBlock === null) return <span className="text-brand-lift" aria-hidden="true">-</span>;
  const pair = `${fmtInterval(row.measuredMsPerBlock)} measured, ${fmtInterval(row.expectedMsPerBlock)} expected`;
  if (row.interval === "drift") return <span className="text-warn-ink">{pair} (differs from assumed)</span>;
  if (row.interval === "unknown") return <span className="text-brand-lift">not measured</span>;
  return <span>{pair}</span>;
}

function fmtDay(date: string): string {
  return date;
}

function fmtDateTime(d: Date): string {
  return d.toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

async function FreshnessTable() {
  const freshnessRead = await getChainFreshnessCached();
  const freshness = freshnessRead.rows;
  const readLabel = fmtDateTime(new Date(freshnessRead.readAt));
  return (
    <>
        <p className="doc-p text-brand-lift">Chain rows read {readLabel}.</p>
        {freshness === null ? (
          <p className="doc-p text-brand-lift">
            The index record could not be read when this page was built. Nothing here is assumed in
            the meantime.
          </p>
        ) : (
          <TableScroll label="Settlements index freshness by chain">
            <table className="fact-table">
              <caption className="sr-only">Settlements index freshness by chain</caption>
              <thead>
                <tr>
                  <th scope="col">Chain</th>
                  <th scope="col">Index last saved</th>
                  <th scope="col" className="num">
                    Behind the newest block
                  </th>
                  <th scope="col">Block interval</th>
                </tr>
              </thead>
              <tbody>
                {freshness.map((row) => (
                  <tr key={row.network}>
                    <td className="whitespace-nowrap">{row.label}</td>
                    <td className="whitespace-nowrap">
                      {row.lastIndexedAt ? fmtDateTime(row.lastIndexedAt) : <span className="text-brand-lift">{row.note ?? "\u2014"}</span>}
                    </td>
                    <td className="num">
                      {row.secondsBehind !== null ? (
                        fmtSeconds(row.secondsBehind)
                      ) : (
                        <span className="text-brand-lift">{row.note === "indexed per payee" ? "per payee" : "not measured"}</span>
                      )}
                    </td>
                    <td>
                      <IntervalCell row={row} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}
    </>
  );
}

export default async function StatusPage() {
  const history = await getStatusHistoryCached(30);
  const renderedAt = new Date();
  const verdict = currentVerdict(history, renderedAt);
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Status", path: "/status" },
  ]);

  // Sort newest first for the table; summarizeByDay returns oldest-first.
  const daysNewestFirst = [...history.days].reverse();
  const sevenDayWindow = sevenUtcDaysEndingYesterday(renderedAt);
  const sevenDay = rollupSevenDaySamples(history.days, sevenDayWindow);
  const sevenDayPct = formatPct1(sevenDay.degraded, sevenDay.total);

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
            <span>Instrument: own uptime</span>
            <span>
              Current:{" "}
              <span className="text-signal">{headWord(verdict)}</span>
            </span>
          </div>
          <div className="page-meta-col">
            <span>vet402</span>
            <span>
              <Link href="/observatory/methodology" className="underline">
                Methodology
              </Link>
            </span>
            <span>Sampled from requests, vet402&apos;s own half-hourly check included</span>
          </div>
        </div>

        <h1 className="page-title mt-8">Status</h1>
        <div className="mt-8 flex flex-col gap-1 sm:flex-row sm:gap-0">
          <p className="shrink-0 text-brand-deep sm:w-[10ch]">Abstract</p>
          <p className="min-w-0 max-w-[62ch] text-brand">
            vet402&apos;s own uptime, measured the same way the rest of this site measures
            anything: no claim without a sample behind it. Nothing on a schedule writes these
            rows. A request to <code>/api/health</code> writes one, at most every five
            minutes unless the status changed, so a quiet day carries fewer samples and a
            silent day carries none. Counts are published as observed, with no assumed 100% on quiet days. Some of those requests are vet402&apos;s: a production check calls
            the endpoint on the hour and the half hour. It is the sample most likely to be red,
            because it is the only one certain to outlive the probe&apos;s one-minute memo rather
            than replay it. <em>A missing observation is never reported as &quot;ok.&quot;</em>
          </p>
        </div>

        <h2 className="sec-head">
          <span className="sec-no">1.</span>
          <span>Current status</span>
        </h2>
        <p className="doc-p">
          {verdict.kind === "fresh" ? (
            <>
              <strong>{verdict.status}</strong>, last sampled {fmtDateTime(verdict.checkedAt)}.{" "}
              <Suspense fallback={<span className="text-brand-lift">Reading settlements index…</span>}>
                <CurrentIndexFreshness />
              </Suspense>
            </>
          ) : verdict.kind === "stale" ? (
            <>
              <strong className="text-warn-ink">stale</strong>. No sample for{" "}
              {fmtAge(verdict.ageMs)} (last: {verdict.lastStatus} at {fmtDateTime(verdict.checkedAt)}).
              vet402&apos;s own check calls <code>/api/health</code> on the hour and the half hour, so a gap
              over {Math.round(STATUS_STALE_AFTER_MS / 60_000)} minutes means samples are not being
              written, which is what a database outage looks like from here. The old value is
              not reported as current.
            </>
          ) : verdict.kind === "unreadable" ? (
            <>
              <strong className="text-block-ink">unknown</strong>. The status record could not be
              read when this page was built. That usually means vet402&apos;s database is unreachable; it is
              not reported as &quot;ok.&quot;
            </>
          ) : (
            <>No sample has been recorded yet.</>
          )}{" "}
          <span className="text-brand-lift">
            History read {fmtDateTime(new Date(history.readAt))}. Page built {fmtDateTime(renderedAt)}.
          </span>
        </p>

        <h2 className="sec-head">
          <span className="sec-no">2.</span>
          <span>Data freshness, by chain</span>
        </h2>
        <p className="doc-p">
          Status above says whether the service answers. This says how current the data behind
          it is. For each chain, when vet402&apos;s settlements index last saved its place, how far
          that place is behind the newest block (the time between the two blocks&apos; own
          timestamps), and whether the chain&apos;s block interval still matches the number
          vet402&apos;s time windows assume. A data lag is not an outage, so it does not change the
          status above. The read time is printed with the table.
        </p>
        {/* Streamed: up to a few seconds of chain reads must not hold the first byte of the page. */}
        <Suspense fallback={<p className="doc-p text-brand-lift">Reading the chains…</p>}>
          <FreshnessTable />
        </Suspense>

        <h2 className="sec-head">
          <span className="sec-no">3.</span>
          <span>Last 30 days, by day</span>
        </h2>
        <p className="doc-p">
          {history.monitoringSince ? (
            <>Monitoring since {fmtDateTime(history.monitoringSince)}.</>
          ) : (
            <>No monitoring history yet. This page went live 2026-08-15.</>
          )}{" "}
          A day with no row below was not observed, which is not the same claim as
          &quot;ok.&quot;
        </p>

        {history.unreadable ? (
          <p className="doc-p text-brand-lift">
            The history could not be read when this page was built. It will reappear once the
            database answers again; nothing here is assumed in the meantime.
          </p>
        ) : daysNewestFirst.length === 0 ? (
          <p className="doc-p text-brand-lift">
            No samples in the last 30 days. Traffic drives the sampling, so a quiet window can be
            empty here even when nothing is wrong. See{" "}
            <Link href="/observatory/methodology" className="underline">
              the methodology
            </Link>{" "}
            for what this page can and cannot claim.
          </p>
        ) : (
          <>
            <p className="doc-p">
              Last 7 days: {sevenDay.degraded} of {sevenDay.total} samples degraded ({sevenDayPct}),{" "}
              {sevenDay.error} errors.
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
                            <span className="text-brand-lift" aria-hidden="true">-</span>
                          )
                        ) : (
                          <span className="text-brand-lift" aria-hidden="true">-</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          </>
        )}

        <h2 className="sec-head">
          <span className="sec-no">4.</span>
          <span>What ok / degraded / error mean here</span>
        </h2>
        <p className="doc-p">
          The same three values the observatory uses, computed by the same probe <code>/api/health</code> runs.
          The write-up is on the{" "}
          <Link href="/observatory/methodology" className="underline">
            methodology
          </Link>{" "}
          page.
        </p>
        <ul className="list-disc space-y-2 pl-5 text-[0.84375rem] text-brand">
          <li>
            <strong>ok</strong>. Scoring and payee lookups both answered.
          </li>
          <li>
            <strong>degraded</strong>. The upstream indexer is behind, or an input was slow, so a lookup may return
            &quot;not verifiable&quot; instead of a number. GET /api/health returns HTTP 200 and the word warn for a
            degraded sample.
          </li>
          <li>
            <strong>error</strong>. Scoring is failing outright. GET /api/health returns HTTP 503 for an error sample.
            A day is marked by its worst sample, not an average, so one bad five minutes is never hidden inside a
            mostly-good day.
          </li>
        </ul>
      </article>
    </main>
  );
}
