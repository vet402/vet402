import { PINNED_ASSETS_WITH_ISSUER_TEXT } from "@/lib/observatory/settlement-assets";
import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { OBSERVATORY_STATE_OG_DESCRIPTION, OBSERVATORY_STATE_OG_TITLE } from "@/lib/og/observatory-copy";
import { OBSERVATORY_STATE_LEAD_FALLBACK, OBSERVATORY_STATE_LEAD_SCOPE } from "@/lib/og/zero-click-1130-copy";
import { ledgerCountsSentence } from "@/lib/x402/aeo-faqs";
import {
  citeAs,
  pageMetadata,
  breadcrumbJsonLd,
  datasetJsonLd,
  OBSERVATORY_SNAPSHOT_CONCEPT_DOI_URL,
  OBSERVATORY_SNAPSHOT_REPO_URL,
} from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { SITE_URL } from "@/lib/site-url";
import { deliveredRates } from "@/lib/observatory/delivered-rates";
import { L1DeliveredRatesTable } from "@/components/observatory/L1DeliveredRatesTable";
import { formatPct1 } from "@/lib/util/pct";
import { withdrawnAbbrTitle, withdrawnChainNote, withdrawnStateLabel } from "@/lib/observatory/l0-verdict";
import { TableScroll } from "@/components/site/TableScroll";
import {
  getObservatoryStatsByChainCached,
  getChainScopeCached,
  getObservatoryStatsCached,
  getCoverageShareCached,
  getMeasurementAgeCached,
} from "@/lib/observatory/cached-reads";
import { getDailyMetricsCoverage, getDailyMetricsHistory, type DailyMetricsRow } from "@/lib/observatory/metrics-rollup";
import { ASYNC_202_FINAL_FAILED_COUNTING_NOTE } from "@/lib/observatory/async-result-public-copy";
import { isRecordsUnread, readDecoration, readRecord } from "@/lib/public/records-read";
import { PublicRecordsFailedPage } from "@/components/site/PublicRecordsFailedPage";
import { humanDuration, maxStaleSecondsOf } from "@/lib/observatory/freshness";
import { PUBLIC_READ_REVALIDATE } from "@/lib/observatory/public-read-revalidate";
import { getAnchors } from "@/lib/observatory/anchors";
import { isSpendingHalted } from "@/lib/observatory/kill-switch";
import { CATALOG_SOURCE } from "@/lib/observatory/catalog-source";
import { CIRCLE_DISCOVERY_SOURCE, SNAPSHOT_ONLY_SOURCES } from "@/lib/observatory/listing-sources";
import { MPP_DIRECTORY_SOURCE } from "@/lib/observatory/mpp-payer";
import { OPERATOR_SOURCE } from "@/lib/observatory/operator-listings";
import { WideColumn } from "@/components/site/WideColumn";
import { publicChainLabel } from "@/lib/observatory/chains";
import { MetricGlossaryLink } from "@/components/observatory/MetricGlossaryLink";
import { CatalogUsabilityLine } from "@/components/observatory/CatalogUsabilityLine";
import { OBSERVATORY_STATE_L1_TABLE_INITIAL_ROWS } from "@/lib/public-page-fold";

/**
 * /observatory/state — the State of x402 headline numbers (design §7).
 *
 * The ecosystem's dead-endpoint and silent-delisting problem has so far been
 * reported only as single-operator anecdotes. These are the same phenomena
 * quantified over the full public catalog — every figure carries its
 * denominator and the fetch-health caveat, and unverified is reported as its
 * own bucket, never folded into fail.
 */

export const metadata: Metadata = pageMetadata({
  title: OBSERVATORY_STATE_OG_TITLE,
  description: OBSERVATORY_STATE_OG_DESCRIPTION,
  path: "/observatory/state",
  perRouteOgImage: true,
});

export const revalidate = 600;

/** 丸めは公開面で 1 つ（src/lib/util/pct.ts・/observatory の判定バーと同じ値。2026-09-29 監査 6 周目）。 */
const pct = formatPct1;

/**
 * カタログ source の見出し。取得時点と取得健全性は source ごとに別の事実なので、
 * 面でも別々に出す（2026-09-19）。未知の source は id のまま出す——黙って
 * 主カタログの名前を貸さない。
 */
const SNAPSHOT_ONLY_NAMES = Object.fromEntries(SNAPSHOT_ONLY_SOURCES.map((s) => [s.source, s.name]));

function catalogSourceLabel(source: string): string {
  if (source === CATALOG_SOURCE) return "Bazaar catalog";
  if (source === MPP_DIRECTORY_SOURCE) return "MPP directory";
  if (source === CIRCLE_DISCOVERY_SOURCE) return "Circle x402 discovery";
  if (source === OPERATOR_SOURCE) return "vet402 operator list";
  if (SNAPSHOT_ONLY_NAMES[source]) return SNAPSHOT_ONLY_NAMES[source];
  return source;
}

/**
 * 履歴チャート（Phase 1.1）。サーバー側で組む素のSVG折れ線2本
 * （日次L0 probes / うちpass・全チェーン合算）。外部チャート依存を
 * 入れないのは紙面様式と自己完結（CSP・自己ホスト）のため。色は
 * currentColor 継承で、既存のテキスト色クラスに追従する。
 */
const HISTORY_DAYS = 60;

function HistoryChart({ rows, lastRollupAt }: { rows: DailyMetricsRow[]; lastRollupAt: string | null }) {
  const byDay = new Map<string, { probes: number; pass: number }>();
  for (const r of rows) {
    const d = byDay.get(r.day) ?? { probes: 0, pass: 0 };
    d.probes += r.l0Probes;
    d.pass += r.l0Pass;
    byDay.set(r.day, d);
  }
  const days = [...byDay.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
  const W = 640;
  const H = 180;
  const PAD = { top: 10, right: 8, bottom: 24, left: 44 };
  const max = Math.max(1, ...days.map(([, d]) => d.probes));
  const x = (i: number) =>
    PAD.left + (days.length === 1 ? 0 : (i * (W - PAD.left - PAD.right)) / (days.length - 1));
  const y = (v: number) => PAD.top + (1 - v / max) * (H - PAD.top - PAD.bottom);
  const path = (pick: (d: { probes: number; pass: number }) => number) =>
    days.map(([, d], i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(pick(d)).toFixed(1)}`).join(" ");
  const first = days[0]?.[0] ?? "";
  const last = days[days.length - 1]?.[0] ?? "";
  const latest = days[days.length - 1]?.[1] ?? { probes: 0, pass: 0 };

  return (
    <figure className="mt-4">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`Daily L0 probes vet402 sent and probes that passed, ${first} to ${last}. The last day is partial. Latest point: ${latest.probes} probes, ${latest.pass} pass. The last point is not a finished day.`}
        className="chart-svg h-auto w-full text-brand-deep"
      >
        <line x1={PAD.left} y1={y(0)} x2={W - PAD.right} y2={y(0)} stroke="currentColor" strokeWidth="1" opacity="0.5" />
        <line x1={PAD.left} y1={PAD.top} x2={PAD.left} y2={y(0)} stroke="currentColor" strokeWidth="1" opacity="0.5" />
        <text x={PAD.left - 6} y={y(max) + 4} textAnchor="end" fontSize="11" fill="currentColor">
          {max.toLocaleString()}
        </text>
        <text x={PAD.left - 6} y={y(0) + 4} textAnchor="end" fontSize="11" fill="currentColor">
          0
        </text>
        <text x={PAD.left} y={H - 6} fontSize="11" fill="currentColor">
          {first}
        </text>
        <text x={W - PAD.right} y={H - 6} textAnchor="end" fontSize="11" fill="currentColor">
          {last}
        </text>
        <path d={path((d) => d.probes)} fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d={path((d) => d.pass)} fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="4 3" opacity="0.75" />
      </svg>
      <figcaption className="doc-caption mt-1">
        Solid line: L0 probes vet402 sent. Dashed line: probes that passed. All chains in the
        rollup, testnets included. The last day is partial because the rollup clock is lastRollupAt
        in the history response{lastRollupAt ? ` (${lastRollupAt})` : ""}. The last point is not a
        finished day.
      </figcaption>
    </figure>
  );
}

export default async function ObservatoryStatePage() {
  const loaded = await readRecord(async () => {
    const [stats, spendingHalted, chainRead, chainScope, history, historyCoverage, coverage, measurementAge, anchors] =
      await Promise.all([
        getObservatoryStatsCached(),
        isSpendingHalted(),
        getObservatoryStatsByChainCached(),
        readDecoration(() => getChainScopeCached(), null),
        getDailyMetricsHistory(HISTORY_DAYS),
        getDailyMetricsCoverage(),
        getCoverageShareCached(),
        getMeasurementAgeCached(),
        getAnchors(1),
      ]);
    return { stats, spendingHalted, chainRead, chainScope, history, historyCoverage, coverage, measurementAge, anchors };
  });
  if (isRecordsUnread(loaded)) {
    return <PublicRecordsFailedPage title="Observatory state" />;
  }
  const { stats, spendingHalted, chainRead, chainScope, history, historyCoverage, coverage, measurementAge, anchors } =
    loaded;
  const chainStats = chainRead.rows;
  const chainReadAt = chainRead.readAt;
  // 2026-09-29 監査: 注記が history.length（チェーン×日の行数、当時 293）を「日数」と
  // 書いていた。日数は行の day の異なり数で数え、範囲は実データの最初と最後の日から出す。
  const historyDays = [...new Set(history.map((r) => r.day))].sort();
  const historyFirstDay = historyDays[0] ?? "";
  const historyLastDay = historyDays[historyDays.length - 1] ?? "";
  const [latestAnchor] = anchors;
  const denom = stats.totalEndpoints;
  const snap = stats.latestSnapshot;
  // 2026-09-19 レビュー W2: `?? []` を外さない。getObservatoryStatsCached は固定キーの
  // unstable_cache（revalidate 300）なので、デプロイ直後の 5 分間は catalogSnapshots を
  // 持たない旧い形の値が返りうる。undefined.length で公開頁が 500 になる経路を塞ぐ。
  const catalogSnapshots = stats.catalogSnapshots ?? [];
  // §2 の分母は §1 の分母から testnet を落としたもの。差を語で言い切らず、
  // 両方の実数とその差を出す（2026-09-19 再レビュー V2・W1）。
  // §2 の分母は「§1 の分母から testnet を落としたもの」。差を語で言い切らず、両方の実数を
  // 出して読み手に引かせる。**差そのものは印字しない**（2026-09-19 最終確認 Note）——
  // この 2 つは別々にキャッシュされた読み取り（observatory:stats と stats-by-chain、各 300s）
  // なので、取り込みのズレが「testnet の件数」として断定され、負なら 0 に丸められていた。
  const chainTotal = chainStats.reduce((n, c) => n + c.totalEndpoints, 0);
  // デプロイ直後の 5 分間は固定キーの unstable_cache が旧い形（照合待ちの数を持たない）を返しうるので 0 に倒す。
  const awaiting = stats.l1.awaitingReread ?? 0;
  const awaiting1d = stats.l1.awaitingRereadOlderThan1d ?? 0;
  const awaiting7d = stats.l1.awaitingRereadOlderThan7d ?? 0;
  const awaitingOldest = stats.l1.awaitingRereadOldestAttemptAt ?? null;
  const rates = deliveredRates({ ...stats.l1, awaitingReread: awaiting, settledResultUnseen: stats.l1.settledResultUnseen ?? 0 });
  const nonce = (await headers()).get("x-nonce") ?? undefined;

  const dataset = datasetJsonLd({
    name: "State of x402",
    // 引用文の名前は llms.txt と方法論 §9 が既に配っている "observatory" に合わせる。
    citeName: "observatory",
    description:
      "Aggregate L0 liveness and L1 settle-through measurements over the full public x402 discovery catalog, broken out by chain.",
    path: "/observatory/state",
    citeUrl: `${SITE_URL}/api/v1/observatory/state`,
    temporalCoverage: snap?.snapshotDate ?? undefined,
    dateModified: snap?.snapshotDate ?? undefined,
    measurementTechnique:
      "L0: one unpaid HTTP probe per catalog-listed endpoint, using the method the catalog entry declares when that method is GET, POST, HEAD, or DELETE, and GET when the entry declares none or a method outside that set, checking for HTTP 402 and whether the advertised price, asset, network and payee agree with the catalog. Fail is published only after consecutive failing probes. L1: a real-money purchase of that chain's pinned asset (" + PINNED_ASSETS_WITH_ISSUER_TEXT + ") made under vet402's own User-Agent, with the settlement transaction re-read on-chain before it is called settled. Stellar is not in the nonce-bound count.",
    variableMeasured: [
      "endpoints on record",
      "active records (not closed)",
      "seen in the latest full read of the Bazaar",
      "delisted endpoints",
      "L0 published pass",
      "L0 published fail",
      "L0 unverified",
      "L1 paid purchase attempts",
      "L1 settled with on-chain receipt",
      "L1 settled (nonce-bound)",
      "L1 settled (amount + payee)",
      "L1 delivered (settled and a 2xx response other than 202 Accepted, with a non-empty body)",
    ],
    keywords: ["x402", "agent payments", "HTTP 402", "endpoint liveness", "settlement", "USDC"],
    retrievedAt: stats.readAt,
    sameAs: [OBSERVATORY_SNAPSHOT_CONCEPT_DOI_URL, OBSERVATORY_SNAPSHOT_REPO_URL],
    distribution: [
      {
        name: "Aggregate snapshot (JSON)",
        encodingFormat: "application/json",
        contentUrl: `${SITE_URL}/api/v1/observatory/state`,
      },
      {
        name: "Daily series per chain (JSON)",
        encodingFormat: "application/json",
        contentUrl: `${SITE_URL}/api/v1/observatory/history?days=${HISTORY_DAYS}`,
      },
      {
        name: "L1 purchase ledger, one row per paid attempt (CSV)",
        encodingFormat: "text/csv",
        contentUrl: `${SITE_URL}/api/v1/observatory/export.csv?days=90`,
      },
      {
        name: "Latest public L0 verdict per endpoint (CSV)",
        encodingFormat: "text/csv",
        contentUrl: `${SITE_URL}/api/v1/observatory/l0/export.csv`,
      },
    ],
  });

  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Observatory", path: "/observatory" },
    { name: "State of x402", path: "/observatory/state" },
  ]);

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet sheet-wide">
        <WideColumn />
        <script
          type="application/ld+json"
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: safeJsonLd(dataset) }}
        />
        <script
          type="application/ld+json"
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }}
        />

        <div className="page-meta">
          <div className="page-meta-col">
            <span>Report: State of x402 (L0 aggregate)</span>
          </div>
          <div className="page-meta-col">
            <span>vet402</span>
            <span>
              <Link href="/observatory" className="underline">
                Full register
              </Link>
            </span>
            <span>
              <Link href="/observatory/erc8004" className="underline">
                ERC-8004 match
              </Link>
              {" · "}
              <Link href="/observatory/methodology" className="underline">
                Methodology
              </Link>
            </span>
          </div>
        </div>

        <details className="mt-6 border border-hair bg-paper">
          <summary className="cursor-pointer list-none px-3 py-2 text-[0.8125rem] font-medium text-brand-deep [&::-webkit-details-marker]:hidden">
            Sources and read times
          </summary>
          <div className="space-y-1 border-t border-hair px-3 py-2 text-[0.8125rem] text-brand-lift">
            {catalogSnapshots.length === 0 ? (
              <p className="m-0">No catalog snapshot yet</p>
            ) : (
              catalogSnapshots.map((s) => (
                <p key={s.source} className="m-0">
                  {catalogSourceLabel(s.source)}
                  {s.status === "fetch_failed" ? (
                    <>
                      {" "}
                      read failed on <span className="text-signal">{s.snapshotDate}</span>
                    </>
                  ) : s.snapshotDate ? (
                    <>
                      {" "}
                      as of <span className="text-signal">{s.snapshotDate}</span>
                    </>
                  ) : (
                    " (not yet read)"
                  )}
                  {s.snapshotOnly ? " (counted for comparison, not measured)" : ""}
                  {s.status !== "fetch_failed" &&
                    (s.source === "cdp_bazaar" && s.cursorPassCompleted === false
                      ? " (first pass in progress: this snapshot is from the reader used before the cursor)"
                      : s.source === "cdp_bazaar" && s.complete === true
                        ? " (strong pass)"
                        : s.source === "cdp_bazaar" && s.complete === false
                          ? " (weak pass: more than 5% of pages unreadable: this catalog's figures provisional)"
                          : s.complete === false || (s.complete === null && s.fetchedCount < s.totalCount)
                            ? " (incomplete fetch: this catalog's figures provisional)"
                            : s.fetchedCount < s.totalCount
                              ? " (duplicate keys counted once)"
                              : "")}
                </p>
              ))
            )}
          </div>
        </details>

        <h1 className="page-title mt-6">State of x402</h1>
        {/* 2026-11-30 SEO: 11 impressions at position 5 and 0 clicks (GSC 2026-10-31..11-27). Answer first, counts with the read time. */}
        <p className="doc-p mt-4 text-brand">
          {(() => {
            const counts = ledgerCountsSentence(stats.l1, stats.readAt);
            return counts ? `${counts} ${OBSERVATORY_STATE_LEAD_SCOPE}` : OBSERVATORY_STATE_LEAD_FALLBACK;
          })()}
        </p>
        <dl className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="text-brand-deep">
              <MetricGlossaryLink id="l1-settled" />
            </dt>
            <dd className="num mt-1 text-xl font-semibold text-brand">{stats.l1.settled.toLocaleString()}</dd>
          </div>
          <div>
            <dt className="text-brand-deep">
              <MetricGlossaryLink id="l1-delivered" />
            </dt>
            <dd className="num mt-1 text-xl font-semibold text-brand">{stats.l1.delivered.toLocaleString()}</dd>
          </div>
          <div>
            <dt className="text-brand-deep">
              <MetricGlossaryLink id="l1-settledNotDelivered" />
            </dt>
            <dd className="num mt-1 text-xl font-semibold text-brand">{stats.l1.settledNotDelivered.toLocaleString()}</dd>
          </div>
          <div>
            <dt className="text-brand-deep">
              <MetricGlossaryLink id="l1-inconclusiveSettled" />
            </dt>
            <dd className="num mt-1 text-xl font-semibold text-brand">{stats.l1.inconclusiveSettled.toLocaleString()}</dd>
          </div>
        </dl>
        <L1DeliveredRatesTable delivered={stats.l1.delivered} rates={rates} className="mt-4" />
        <p className="doc-p mt-4 text-brand">
          Read at <span className="text-signal">{stats.readAt}</span>. Same four counts appear on the{" "}
          <Link href="/" className="doc-link">
            home page
          </Link>
          . Names:{" "}
          <Link href="/observatory/glossary" className="doc-link">
            metrics glossary
          </Link>
          .
        </p>
        <p className="doc-p mt-2 text-[0.8125rem] text-brand-lift">
          L1 purchases: last attempt at{" "}
          <span className="text-brand">{stats.l1.lastAttemptAt ?? "not recorded yet"}</span>. vet402 spending on new
          purchases:{" "}
          <span className="text-brand">{spendingHalted.halted ? "halted" : "active"}</span>. The JSON at{" "}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a href="/api/v1/observatory/state" className="doc-link">
            /api/v1/observatory/state
          </a>{" "}
          carries the same two fields and may carry a different <code>retrievedAt</code> when the CDN serves a cached
          response.
        </p>
        <p className="doc-p mt-4">
          Purchase counts by chain are listed at{" "}
          <Link href="/x402/chains" className="doc-link">
            x402 and MPP payments by chain
          </Link>
          . The L0 rows behind section 1 are in{" "}
          <a href="/api/v1/observatory/l0/export.csv" className="doc-link">
            /api/v1/observatory/l0/export.csv
          </a>{" "}
          (CC BY 4.0). Dated snapshot report:{" "}
          <Link href="/x402/report/2026-11" className="doc-link">
            State of x402: November 2026
          </Link>
          .
        </p>
        <details className="mt-4 border border-hair bg-paper">
          <summary className="cursor-pointer list-none px-3 py-2 text-[0.8125rem] text-brand-deep [&::-webkit-details-marker]:hidden">
            Dataset citation and cache behavior
          </summary>
          <div className="space-y-3 border-t border-hair px-3 py-3">
            <p className="doc-p m-0">
              {citeAs("observatory", `${SITE_URL}/api/v1/observatory/state`, stats.readAt)}
            </p>
            <p className="doc-p m-0">
              This citation names the state aggregate, read at {stats.readAt}. It covers the headline totals, the L1
              purchase counts, and the listing-change counts. Those three come from that read. It does not cover the
              chain table in section 2, the history graph, or the coverage share. The history graph uses lastRollupAt
              from the history response
              {historyCoverage.lastRollupAt ? ` (${historyCoverage.lastRollupAt})` : ""}. The coverage share states its
              own read time in section 5. The shared read behind the state aggregate is reused for up to{" "}
              {PUBLIC_READ_REVALIDATE} seconds. The JSON at{" "}
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
              <a href="/api/v1/observatory/state" className="doc-link">
                /api/v1/observatory/state
              </a>{" "}
              can additionally sit on the CDN for up to{" "}
              {humanDuration(maxStaleSecondsOf("public, s-maxage=900, stale-while-revalidate=1800"))} (s-maxage 900 plus
              stale-while-revalidate 1800). A later API response can therefore carry a different retrievedAt and
              different counts.
            </p>
          </div>
        </details>
        <div className="mt-6 flex flex-col gap-1 sm:flex-row sm:gap-0">
          <p className="shrink-0 text-brand-deep sm:w-[10ch]">Abstract</p>
          <p className="min-w-0 max-w-[62ch] text-brand">
            Reports of dead endpoints and silent catalog delisting in the x402 ecosystem have so
            far been anecdotes from individual operators. The figures below are the same
            phenomena measured across the <strong>entire public discovery catalog</strong>, with
            denominators attached. <em>unverified</em> is its own bucket: an entry that cannot
            be machine-checked is not counted as dead.
          </p>
        </div>
        <CatalogUsabilityLine u={stats.catalogUsability} readDate={stats.readAt.slice(0, 10)} className="doc-p mt-4 text-brand-lift" />

        <h2 className="sec-head">
          <span className="sec-no">1.</span>
          <span>Headline measurements</span>
        </h2>
        <TableScroll label="State of x402 headline measurements">
          <table className="fact-table">
            <caption className="sr-only">State of x402 headline measurements</caption>
            <thead>
              <tr>
                <th scope="col">Measurement</th>
                <th scope="col" className="num">
                  Count
                </th>
                <th scope="col" className="num">
                  Share
                </th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="text-brand">Endpoints on record (denominator)</td>
                <td className="num">{denom.toLocaleString()}</td>
                <td className="num">-</td>
              </tr>
              <tr>
                <td className="text-brand">
                  Active records (not closed. A Bazaar record stays active after it leaves the catalog)
                </td>
                <td className="num">{stats.activeEndpoints.toLocaleString()}</td>
                <td className="num">{pct(stats.activeEndpoints, denom)}</td>
              </tr>
              <tr>
                <td className="text-brand">
                  Host on a temporary tunnel suffix (ngrok, trycloudflare.com, and the other pooled suffixes in{" "}
                  <code>catalogUsability</code> on the state API)
                </td>
                <td className="num">{stats.onTemporaryHost.toLocaleString()}</td>
                <td className="num">{pct(stats.onTemporaryHost, denom)}</td>
              </tr>
              <tr>
                <td className="text-brand">
                  Endpoints with at least one delivered purchase (same as <code>l1.endpointsDelivered</code>)
                </td>
                <td className="num">{stats.l1.endpointsDelivered.toLocaleString()}</td>
                <td className="num">{pct(stats.l1.endpointsDelivered, denom)}</td>
              </tr>
              {snap ? (
                <tr>
                  <td className="text-brand">Seen in the latest full read of the Bazaar ({snap.snapshotDate})</td>
                  <td className="num">{snap.fetchedCount.toLocaleString()}</td>
                  <td className="num">{pct(snap.fetchedCount, snap.totalCount)} of the catalog&apos;s own total</td>
                </tr>
              ) : null}
              <tr>
                <td className="text-brand">Delisted (absent on a complete fetch)</td>
                <td className="num">{stats.delistedEndpoints.toLocaleString()}</td>
                <td className="num">{pct(stats.delistedEndpoints, denom)}</td>
              </tr>
              <tr>
                <td className="text-brand">
                  Payment wall answers a valid 402 (published pass)
                </td>
                <td className="num">{stats.publishedPass.toLocaleString()}</td>
                <td className="num">{pct(stats.publishedPass, denom)}</td>
              </tr>
              {/* 2026-09-29 敵対的監査 4 周目: 上の pass は掲載落ちを含み、掲載中の件数を上回り得る。
                  掲載中の分と、その中で最新の probe が 7 日より前のものを内訳で出す。 */}
              <tr>
                <td className="text-brand">
                  of which active (the rest are delisted endpoints whose latest probe passed)
                </td>
                <td className="num">{stats.publishedPassActive.toLocaleString()}</td>
                <td className="num">{pct(stats.publishedPassActive, stats.activeEndpoints)} of active</td>
              </tr>
              <tr>
                <td className="text-brand">of those active, latest probe more than 7 days old</td>
                <td className="num">{stats.publishedPassActiveProbeOlderThan7d.toLocaleString()}</td>
                <td className="num">{pct(stats.publishedPassActiveProbeOlderThan7d, stats.publishedPassActive)}</td>
              </tr>
              <tr>
                <td className="text-brand">
                  Payment wall failing on ≥2 consecutive probes, and still active (published fail)
                </td>
                <td className="num">{stats.publishedFail.toLocaleString()}</td>
                <td className="num">{pct(stats.publishedFail, denom)}</td>
              </tr>
              <tr>
                <td className="text-brand">
                  of published fail, latest failing probe more than 30 days old (stale fail face)
                </td>
                <td className="num">{stats.publishedFailProbeOlderThan30d.toLocaleString()}</td>
                <td className="num">{pct(stats.publishedFailProbeOlderThan30d, stats.publishedFail)}</td>
              </tr>
              <tr>
                <td className="text-brand">
                  {withdrawnStateLabel()}
                </td>
                <td className="num">{(stats.withdrawnFail ?? 0).toLocaleString()}</td>
                <td className="num">{pct(stats.withdrawnFail ?? 0, denom)}</td>
              </tr>
              <tr>
                <td className="text-brand">Unverified (gate unmet, or not yet probed)</td>
                <td className="num">{stats.publishedUnverified.toLocaleString()}</td>
                <td className="num">{pct(stats.publishedUnverified, denom)}</td>
              </tr>
              <tr>
                <td className="text-brand">
                  No HTTP method, or a method other than GET, POST, HEAD, or DELETE (the probe uses GET)
                </td>
                <td className="num">{stats.methodUndeclared.toLocaleString()}</td>
                <td className="num">{pct(stats.methodUndeclared, denom)}</td>
              </tr>
            </tbody>
          </table>
        </TableScroll>

        <h2 className="sec-head">
          <span className="sec-no">2.</span>
          <span>By chain</span>
        </h2>
        <p className="doc-p">
          L0 observation has always been chain-agnostic and costs nothing to run, so this table
          covers every chain the public catalog lists an endpoint on. That is a wider set than the chains
          L1 purchasing has reached, which are the rows of the by-chain table in §3.
        </p>
        <details className="mt-2 border border-hair bg-paper">
          <summary className="cursor-pointer list-none px-3 py-2 text-[0.8125rem] text-brand-deep [&::-webkit-details-marker]:hidden">
            Which chains and listings this table counts
          </summary>
        <p className="doc-p px-3">
          Mainnets
          only: a row appears only for a network id vet402 knows to be a mainnet. Testnet listings
          (Base Sepolia, Solana devnet, Arc testnet, Celo Sepolia and the other testnets vet402 names)
          are excluded below, and so is a network id vet402 cannot name as either
          {chainScope && chainScope.unclassified.length > 0 ? (
            <>
              {" "}(as this page was rendered:{" "}
              {chainScope.unclassified.map((u, i) => (
                <span key={u.network}>
                  {i > 0 ? ", " : ""}
                  <code>{u.network}</code> × {u.totalEndpoints.toLocaleString()}
                </span>
              ))}
              )
            </>
          ) : null}{" "}
          rather than assumed to be a mainnet.
          That makes this table&apos;s denominator narrower than the one in §1, which counts every
          listing on record including testnets: the rows here sum to{" "}
          {chainTotal.toLocaleString()}, against {denom.toLocaleString()} in §1, and the testnet
          {chainScope ? ` (${chainScope.testnetEndpoints.toLocaleString()})` : ""} and unnamed listings
          this table drops are the difference. The two figures come from separate reads,
          up to a few minutes apart, so read that difference as of those reads rather than as a
          fixed count. The two denominators are otherwise the same set: both apply the
          same exclusion of endpoints paying vet402&apos;s own addresses.{" "}
          {/* 2026-09-19 最終確認 Note: 値そのものが無いとき（デプロイ直後、固定キーの
              unstable_cache が旧い形を返している 5 分間）は、件数の文を**出さない**。
              `?? true` で倒すと「設定あり・除外 0 件」という、確かめていない側に読める。 */}
          {stats.operatorExclusionConfigured === undefined
            ? ""
            : stats.operatorExclusionConfigured
              ? `As this page was rendered that exclusion was taking out ${(stats.operatorEndpointsExcluded ?? 0).toLocaleString()} of them. The count is printed rather than the rule, so a day when it removes nothing reads as nothing removed.`
              : "As this page was rendered no such address was on file, so the exclusion is a no-op here: it takes out nothing because there is nothing to take out, which is a different state from having checked and found none."}
        </p>
        </details>
        <p className="doc-p">This chain table was read at {chainReadAt}.</p>
        <p className="doc-p">{withdrawnChainNote()}</p>
        {chainStats.length === 0 ? (
          <p className="doc-p text-brand-lift">No chain data yet.</p>
        ) : (
          <details className="mt-2 border border-hair bg-paper">
            <summary className="cursor-pointer list-none px-3 py-2 text-[0.8125rem] text-brand-deep [&::-webkit-details-marker]:hidden">
              By chain table ({chainStats.length} mainnets)
            </summary>
            <TableScroll label="State of x402 by chain">
              {/* 2026-09-02 デザイン監査 P1: 390px で数値列が 1 つも見えなかった。先頭列は
                  TableScroll が sticky にする。ここでは列間を 0.75rem に詰め、見出しを
                  短くして、Chain + Endpoints + Listed が 358px の紙面に入るようにする。 */}
              <table className="fact-table [&_td]:pr-3 [&_th]:pr-3">
                <caption className="sr-only">State of x402 by chain</caption>
                <thead>
                  <tr>
                    <th scope="col">Chain</th>
                    <th scope="col" className="num">
                      <abbr title="Endpoints on record" className="no-underline">n</abbr>
                    </th>
                    <th scope="col" className="num">
                      Listed
                    </th>
                    <th scope="col" className="num">
                      Pass
                    </th>
                    <th scope="col" className="num">
                      Fail
                    </th>
                    <th scope="col" className="num">
                      <abbr title={withdrawnAbbrTitle()} className="no-underline">Wdn</abbr>
                    </th>
                    <th scope="col" className="num">
                      Unverified
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {chainStats.map((c) => (
                    <tr key={c.chain}>
                      {/* 生の CAIP-2 id（solana:EtWT… 44 字）が 600px の列を作っていた。390px では 9rem で切る（title に全文）。 */}
                      <td className="text-brand">
                        <span className="block max-w-[9rem] truncate sm:max-w-none" title={c.network || c.chain}>
                          {c.label || publicChainLabel(c.chain)}
                        </span>
                      </td>
                      <td className="num">{c.totalEndpoints.toLocaleString()}</td>
                      <td className="num">{pct(c.activeEndpoints, c.totalEndpoints)}</td>
                      <td className="num">{pct(c.publishedPass, c.totalEndpoints)}</td>
                      <td className="num">{pct(c.publishedFail, c.totalEndpoints)}</td>
                      <td className="num">{pct(c.withdrawnFail ?? 0, c.totalEndpoints)}</td>
                      <td className="num">{pct(c.publishedUnverified, c.totalEndpoints)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          </details>
        )}

        <h2 className="sec-head">
          <span className="sec-no">3.</span>
          <span>L1: real purchases</span>
        </h2>
        {stats.l1.attempts === 0 ? (
          <p className="doc-p text-brand-lift">
            No purchases attempted yet. When active, this section reports settlement penetration
            over real paid requests, each backed by an on-chain receipt, alongside how many of
            those settled attempts also returned the thing being sold.
          </p>
        ) : (
          <>
          <details className="mt-2 border border-hair bg-paper">
            <summary className="cursor-pointer list-none px-3 py-2 text-[0.8125rem] text-brand-deep [&::-webkit-details-marker]:hidden">
              Primary L1 measurements ({OBSERVATORY_STATE_L1_TABLE_INITIAL_ROWS} headline rows)
            </summary>
          <TableScroll label="L1 real-purchase measurements">
            <table className="fact-table">
              <caption className="sr-only">L1 real-purchase measurements</caption>
              <thead>
                {/* 2026-09-04 外部監査 E・P1-13: "Share" 1 列に、attempts を分母にする行と
                    endpoints を分母にする行が混ざっていた。同じ見出しの下に別の分母を置くと
                    読者は 2 つの率を比べてしまう。分母を列見出しに書く。 */}
                <tr>
                  <th scope="col">Measurement</th>
                  <th scope="col" className="num">
                    Count
                  </th>
                  <th scope="col" className="num">
                    Share of its own denominator
                  </th>
                </tr>
              </thead>
              <tbody>
                {/* 2026-09-04 監査 E: Share 列は上 2 行が attempts 分母、下 2 行が endpoints 分母で、
                    同じ列見出しの下に 2 つの分母が黙って混ざっていた。行ラベルに分母を書く。 */}
                <tr>
                  <td className="text-brand">
                    <MetricGlossaryLink id="l1-attempts" className="underline" /> (money signed and sent): the denominator
                    of the next row
                  </td>
                  <td className="num">{stats.l1.attempts.toLocaleString()}</td>
                  <td className="num">- (denominator)</td>
                </tr>
                <tr>
                  <td className="text-brand">
                    <MetricGlossaryLink id="l1-settled" className="underline" />: transfer re-read on-chain
                  </td>
                  <td className="num">{stats.l1.settled.toLocaleString()}</td>
                  <td className="num">{pct(stats.l1.settled, stats.l1.attempts)} of attempts</td>
                </tr>
                {/* 2026-09-05 セキュリティ監査 S-4 / S-17: settled を 1 段で出していた。
                    nonce 束縛は 2026-09-04 12:00 UTC からで、それ以前の行は金額・宛先・
                    資産の一致までしか言えない。旧行は降格しない——強度を並べるだけ。
                    2 行の和は必ず上の settled と一致する。 */}
                <tr>
                  <td className="text-brand">
                    settled (nonce-bound): the re-read matched the one-time value stored for that purchase, so the transaction is the one for this purchase. Stellar is not in this count. The Stellar re-read checks payer, payee, amount and asset
                  </td>
                  <td className="num">{stats.l1.settledNonceBound.toLocaleString()}</td>
                  <td className="num">{pct(stats.l1.settledNonceBound, stats.l1.settled)} of settled</td>
                </tr>
                <tr>
                  <td className="text-brand">
                    settled (amount + payee): the re-read matched payer, payee, amount and asset and did not bind a one-time value. This tier holds rows settled before 2026-09-04 12:00 UTC, and Stellar rows
                  </td>
                  <td className="num">{stats.l1.settledAmountPayeeOnly.toLocaleString()}</td>
                  <td className="num">
                    {pct(stats.l1.settledAmountPayeeOnly, stats.l1.settled)} of settled
                  </td>
                </tr>
                <tr>
                  <td className="text-brand">
                    settled whose settlement block time falls within -5/+15 minutes of the attempt
                  </td>
                  <td className="num">{stats.l1.settledTimeWindowOk.toLocaleString()}</td>
                  <td className="num">{pct(stats.l1.settledTimeWindowOk, stats.l1.settled)} of settled</td>
                </tr>
                <tr>
                  <td className="text-brand">
                    settled with no settlement block time on record (neither inside nor outside that window)
                  </td>
                  <td className="num">{stats.l1.settledTimeWindowUnknown.toLocaleString()}</td>
                  <td className="num">
                    {pct(stats.l1.settledTimeWindowUnknown, stats.l1.settled)} of settled
                  </td>
                </tr>
                {/* 2026-09-20: settled のうち、tx を売り手が名指さず vet402 の決済索引が貼った件数
                    （settlement-source.ts）。証拠の強さとは別の軸なので、上の 2 行の和には入らない。 */}
                <tr>
                  <td className="text-brand">
                    settled where the seller returned no receipt and vet402&apos;s own settlements index found the
                    transfer afterwards (same on-chain re-read as the rest)
                  </td>
                  <td className="num">{stats.l1.settledLateLinked.toLocaleString()}</td>
                  <td className="num">{pct(stats.l1.settledLateLinked, stats.l1.settled)} of settled</td>
                </tr>
                {/* 2026-09-04 外部監査 E・P0-3: settled と delivered は別の事実。
                    本番実測では settled のうち 120 件が非 2xx だった。 */}
                <tr>
                  <td className="text-brand">
                    <MetricGlossaryLink id="l1-delivered" className="underline" />: settled and the paid request answered{" "}
                    <code>2xx</code> other than <code>202 Accepted</code> with a non-empty body
                  </td>
                  <td className="num">{stats.l1.delivered.toLocaleString()}</td>
                  {/* 2026-09-29 監査 5 周目: 「45.2% of attempts」だけだと、分母に保留（inconclusive）と照合待ちが
                      入っていることが見えない。率は消さず、分母を変えた率を並べる（delivered-rates.ts・API の l1Rates）。 */}
                  <td className="num">
                    {pct(stats.l1.delivered, stats.l1.attempts)} of attempts ·{" "}
                    {pct(stats.l1.delivered, rates.denominators.notHeld)} of attempts not held (vet402&apos;s hold) ·{" "}
                    {pct(stats.l1.delivered, rates.denominators.finalOutcome)} of attempts counted in the delivery rate
                    ({rates.denominators.finalOutcome.toLocaleString()}: attempts, less held and awaiting on-chain verification)
                  </td>
                </tr>
              </tbody>
            </table>
          </TableScroll>
          </details>
          <details className="mt-2 border border-hair bg-paper">
            <summary className="cursor-pointer list-none px-3 py-2 text-[0.8125rem] text-brand-deep [&::-webkit-details-marker]:hidden">
              More L1 measurements (held, inconclusive, and per-endpoint breakdown)
            </summary>
            <TableScroll label="L1 real-purchase measurements, continued">
              <table className="fact-table">
                <caption className="sr-only">L1 real-purchase measurements, continued</caption>
                <thead>
                  <tr>
                    <th scope="col">Measurement</th>
                    <th scope="col" className="num">
                      Count
                    </th>
                    <th scope="col" className="num">
                      Share of its own denominator
                    </th>
                  </tr>
                </thead>
                <tbody>
                <tr>
                  <td className="text-brand">
                    Awaiting on-chain verification (<code>settle_claimed</code>): the seller asserted a settlement
                    and vet402 has not yet read it on-chain: in attempts, in neither delivered nor held (vet402&apos;s
                    hold below); its ledger <code>held_reason</code> is empty
                  </td>
                  <td className="num">{awaiting.toLocaleString()}</td>
                  <td className="num">
                    {pct(awaiting, stats.l1.attempts)} of attempts · {awaiting1d.toLocaleString()} waiting more
                    than 1 day, {awaiting7d.toLocaleString()} more than 7 days
                    {awaitingOldest ? ` (oldest attempt ${awaitingOldest.slice(0, 10)})` : ""}
                  </td>
                </tr>
                {/* 2026-09-05: 支払い後 4xx を「売り手が納品しなかった」として出していた。
                    4xx は「送られた要求が不正」であり、我々は空のボディ・API キー無しで買う。
                    行は消さず、判定を保留にして別枠へ出す（delivery.ts が規則の正典）。 */}
                {/* 2026-09-17 Issue #29: 保留は settled の中だけではない。決済レシートなしの 4xx
                    （売り手が決済前に要求を検証して断った形）と、我々の資金切れ期間の 402・5xx も
                    保留に入る。理由別に出し、settled の分だけを下の差し引きに使う。 */}
                <tr>
                  <td className="text-brand">
                    Inconclusive: held, not counted against the seller on this page&apos;s delivery rates. The paid
                    request answered <code>4xx</code>, or it ran while vet402&apos;s payer wallet was unfunded.
                    &ldquo;Held&rdquo; here means rows with a ledger <code>held_reason</code>; attempts awaiting on-chain
                    verification are the row above. The decision API counts <code>seller_fixable_input</code> on the
                    seller side while the ledger <code>held_reason</code> stays <code>settled_4xx</code>. Reason code{" "}
                    <code>l1_not_counted_held</code> counts held rows except seller_fixable_input, plus rows awaiting
                    on-chain verification
                  </td>
                  <td className="num">{stats.l1.inconclusive.toLocaleString()}</td>
                  <td className="num">{pct(stats.l1.inconclusive, stats.l1.attempts)} of attempts</td>
                </tr>
                <tr>
                  <td className="text-brand">
                    of which settled and answered <code>4xx</code>
                  </td>
                  <td className="num">{stats.l1.inconclusiveByReason.settled4xx.toLocaleString()}</td>
                  <td className="num">
                    {pct(stats.l1.inconclusiveByReason.settled4xx, stats.l1.attempts)} of attempts (
                    {pct(stats.l1.inconclusiveByReason.settled4xx, stats.l1.settled)} of settled)
                  </td>
                </tr>
                <tr>
                  <td className="text-brand">
                    of which answered <code>4xx</code> (not <code>402</code>) with no settlement receipt
                  </td>
                  <td className="num">{stats.l1.inconclusiveByReason.unsettled4xx.toLocaleString()}</td>
                  <td className="num">{pct(stats.l1.inconclusiveByReason.unsettled4xx, stats.l1.attempts)} of attempts</td>
                </tr>
                <tr>
                  <td className="text-brand">
                    of which answered <code>402</code> or <code>5xx</code> while vet402&apos;s Base payer wallet was out
                    of USDC (2026-09-13 00:00 to 2026-09-15 23:49 UTC)
                  </td>
                  <td className="num">{stats.l1.inconclusiveByReason.payerUnfunded.toLocaleString()}</td>
                  <td className="num">{pct(stats.l1.inconclusiveByReason.payerUnfunded, stats.l1.attempts)} of attempts</td>
                </tr>
                <tr>
                  <td className="text-brand">
                    <MetricGlossaryLink id="l1-settledNotDelivered" className="underline" /> (a <code>3xx</code>, a{" "}
                    <code>5xx</code> or an empty <code>2xx</code> body). vet402 does not count these as a malformed request. A{" "}
                    <code>202 Accepted</code> or no answer before vet402 stopped waiting is not here: vet402 did not
                    see the result ({stats.l1.settledResultUnseen.toLocaleString()} rows, <code>l1.settledResultUnseen</code>).{" "}
                    {ASYNC_202_FINAL_FAILED_COUNTING_NOTE}
                  </td>
                  <td className="num">{stats.l1.settledNotDelivered.toLocaleString()}</td>
                  <td className="num">{pct(stats.l1.settledNotDelivered, stats.l1.attempts)} of attempts</td>
                </tr>
                <tr>
                  <td className="text-brand">
                    <MetricGlossaryLink id="l1-endpointsAttempted" className="underline" />: the denominator of the next
                    row
                  </td>
                  <td className="num">{stats.l1.endpointsAttempted.toLocaleString()}</td>
                  <td className="num">- (denominator)</td>
                </tr>
                <tr>
                  <td className="text-brand">
                    <MetricGlossaryLink id="l1-endpointsSettled" className="underline" /> (share of{" "}
                    <MetricGlossaryLink id="l1-endpointsAttempted" className="underline" />)
                  </td>
                  <td className="num">{stats.l1.endpointsSettled.toLocaleString()}</td>
                  <td className="num">
                    {pct(stats.l1.endpointsSettled, stats.l1.endpointsAttempted)} of endpoints purchased from
                  </td>
                </tr>
                {/* 2026-09-29 敵対的監査 4 周目: 上の行は、売り手がレシートで名指した tx と、売り手が
                    レシートを返さず vet402 の索引が見つけた tx を同じ顔で数えていた。 */}
                <tr>
                  <td className="text-brand">
                    <MetricGlossaryLink id="l1-endpointsSettledSellerReceipt" className="underline" />
                  </td>
                  <td className="num">{stats.l1.endpointsSettledSellerReceipt.toLocaleString()}</td>
                  <td className="num">
                    {pct(stats.l1.endpointsSettledSellerReceipt, stats.l1.endpointsAttempted)} of endpoints purchased from
                  </td>
                </tr>
                <tr>
                  <td className="text-brand">
                    <MetricGlossaryLink id="l1-endpointsSettledIndexOnly" className="underline" />: no seller
                    receipt on record. Settled rows use vet402&apos;s settlements index or a Circle Gateway batch
                  </td>
                  <td className="num">{stats.l1.endpointsSettledIndexOnly.toLocaleString()}</td>
                  <td className="num">
                    {pct(stats.l1.endpointsSettledIndexOnly, stats.l1.endpointsAttempted)} of endpoints purchased from
                  </td>
                </tr>
                <tr>
                  <td className="text-brand">
                    <MetricGlossaryLink id="l1-endpointsDelivered" className="underline" />
                  </td>
                  <td className="num">{stats.l1.endpointsDelivered.toLocaleString()}</td>
                  <td className="num">
                    {pct(stats.l1.endpointsDelivered, stats.l1.endpointsAttempted)} of endpoints purchased from
                  </td>
                </tr>
                </tbody>
              </table>
            </TableScroll>
          </details>
          </>
        )}
        {stats.l1.byChain.length > 0 && (
          <details className="mt-4 border border-hair bg-paper">
            <summary className="cursor-pointer list-none px-3 py-2 text-[0.8125rem] text-brand-deep [&::-webkit-details-marker]:hidden">
              L1 purchases by chain ({stats.l1.byChain.length} chains)
            </summary>
          <TableScroll label="L1 purchases by chain">
            <table className="fact-table">
              <caption className="sr-only">L1 purchases by chain</caption>
              <thead>
                <tr>
                  <th scope="col">Chain</th>
                  <th scope="col" className="num">
                    Paid attempts
                  </th>
                  <th scope="col" className="num">
                    Settled
                  </th>
                  <th scope="col" className="num">
                    Delivered
                  </th>
                  <th scope="col" className="num">
                    Inconclusive
                  </th>
                  <th scope="col" className="num">
                    settled (nonce-bound)
                  </th>
                  <th scope="col" className="num">
                    settled (amount + payee)
                  </th>
                </tr>
              </thead>
              <tbody>
                {stats.l1.byChain.map((c) => (
                  <tr key={c.chain}>
                    <td className="text-brand">
                      <span className="block max-w-[9rem] truncate sm:max-w-none" title={c.network || c.chain}>
                        {c.label || publicChainLabel(c.chain)}
                      </span>
                    </td>
                    <td className="num">{c.attempts.toLocaleString()}</td>
                    <td className="num">{c.settled.toLocaleString()}</td>
                    <td className="num">{c.delivered.toLocaleString()}</td>
                    <td className="num">{c.inconclusive.toLocaleString()}</td>
                    <td className="num">{c.settledNonceBound.toLocaleString()}</td>
                    <td className="num">{c.settledAmountPayeeOnly.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
          </details>
        )}
        <p className="doc-p">
          The two settled rows above split the same {stats.l1.settled.toLocaleString()} receipts by how
          strong the evidence behind each is, and they sum back to it. The split labels strength. It
          does not change the count. Signature-nonce binding shipped at 2026-09-04 12:00 UTC. Receipts
          confirmed before then were matched on payer, payee, amount and asset. A seller holding
          several listings at the same price and payee could satisfy that check with a transfer received
          earlier. Stellar rows are in the amount and payee count. The Stellar re-read checks payer,
          payee, amount and asset and does not bind a one-time value. Those rows keep the settled label.
          Demoting one would assert that the transfer was not the one bought, and the record does not
          show that. The machine-readable form is <code>l1.settledNonceBound</code> and{" "}
          <code>l1.settledAmountPayeeOnly</code>, per chain in <code>l1.byChain</code> (this L1
          breakdown is not mainnet-filtered, so it sums to the L1 totals; the §2 table above is L0 and
          mainnets-only).{" "}
          <Link href="/observatory/methodology" className="underline">
            Methodology
          </Link>{" "}
          states what each strength does and does not establish.
        </p>
        <p className="doc-p">
          Attempt and settled counts above are as reported by <code>/api/v1/observatory/state</code>{" "}
          (<code>l1.attempts</code>, <code>l1.settled</code>): an attempt is a paid request whose payment was
          signed and sent, whatever the seller answered. The per-endpoint cells on the{" "}
          <Link href="/observatory" className="underline">
            register
          </Link>{" "}
          use the same denominator, and so does <code>history</code>: its rows are the same attempts, cut
          by UTC day and chain, recomputed for the trailing 14 days on each rollup, so its totals trail
          this table by whatever settled after the last rollup (the response says through which day it is
          rolled up, and when). Other machine-readable surfaces (<code>decisions</code>,{" "}
          <code>export.csv</code>) apply their own definition of an attempt and can differ; when a number is
          quoted from this site, the state API is the one to cite.
        </p>

        <h2 className="sec-head">
          <span className="sec-no">4.</span>
          <span>Listing-change events observed</span>
        </h2>
        <details className="mt-2 border border-hair bg-paper">
          <summary className="cursor-pointer list-none px-3 py-2 text-[0.8125rem] text-brand-deep [&::-webkit-details-marker]:hidden">
            Listing-change event counts
          </summary>
          <TableScroll label="Catalog listing-change events observed to date">
            <table className="fact-table">
              <caption className="sr-only">Catalog listing-change events observed to date</caption>
              <thead>
                <tr>
                  <th scope="col">Event</th>
                  <th scope="col" className="num">
                    Count
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="text-brand">delisted (vanished from a complete fetch)</td>
                  <td className="num">{stats.eventCounts.delisted.toLocaleString()}</td>
                </tr>
                <tr>
                  <td className="text-brand">relisted (returned after a delisting)</td>
                  <td className="num">{stats.eventCounts.relisted.toLocaleString()}</td>
                </tr>
                <tr>
                  <td className="text-brand">
                    settle_drop (catalog-reported 30-day calls fell ≥70% from a ≥100 base)
                  </td>
                  <td className="num">{stats.eventCounts.settleDrop.toLocaleString()}</td>
                </tr>
              </tbody>
            </table>
          </TableScroll>
        </details>

        <h2 className="sec-head">
          <span className="sec-no">5.</span>
          <span>Coverage and ledger integrity</span>
        </h2>
        <p className="doc-p">
          <strong>Coverage (7-day window):</strong>{" "}
          {coverage.pct === null
            ? "no active endpoints on record"
            : `${coverage.measuredLast7d.toLocaleString()} of ${coverage.activeEndpoints.toLocaleString()} active records (${coverage.pct}% of active records) carry an L0 measurement from the last 7 days`}
          . This is the machine definition behind &quot;endpoints under regular
          verification&quot;. Numerator and denominator as stated, nothing else. This page read
          that share at {coverage.readAt}. The response at {SITE_URL}/api/v1/observatory/state
          carries its own retrievedAt. This page reuses the shared read for up to{" "}
          {PUBLIC_READ_REVALIDATE} seconds.
        </p>
        <p className="doc-p">
          <strong>Measurement age:</strong> among {measurementAge.l0.activeEndpoints.toLocaleString()} active records
          in the same population,{" "}
          {measurementAge.l0.within24h.toLocaleString()} were probed within 24 hours,{" "}
          {measurementAge.l0.never.toLocaleString()} have no probe on record
          {measurementAge.l0.p50Hours !== null
            ? `, and the median age among probed records is ${measurementAge.l0.p50Hours} hours`
            : ""}
          . L1: {measurementAge.l1.resourceKeysWithPurchase.toLocaleString()} resource keys with at least one paid
          attempt, {measurementAge.l1.purchasedWithin30d.toLocaleString()} bought within 30 days
          {measurementAge.l1.p50Days !== null ? ` (median ${measurementAge.l1.p50Days} days since last purchase)` : ""}
          . Read at {measurementAge.readAt}. Full buckets and percentiles are on{" "}
          {SITE_URL}/api/v1/observatory/state under <code>measurementAge</code>.
        </p>
        <p className="doc-p">
          <strong>Ledger integrity:</strong>{" "}
          {latestAnchor ? (
            <>
              daily hash chain over the full purchase ledger, latest root ({latestAnchor.day}):{" "}
              <code>{latestAnchor.rootHash.slice(0, 16)}…</code> over that day&apos;s{" "}
              {latestAnchor.entryCount.toLocaleString()} ledger entries (an anchor counts the rows it hashed, not
              the L1 attempts above).
            </>
          ) : (
            <>
              daily hash chain starts with the first anchored day. See{" "}
              <code>/api/v1/observatory/anchors</code>.
            </>
          )}
        </p>
        {latestAnchor ? (
          <details className="mt-2 border border-hair bg-paper">
            <summary className="cursor-pointer list-none px-3 py-2 text-[0.8125rem] text-brand-deep [&::-webkit-details-marker]:hidden">
              What a root shows and how to check the chain
            </summary>
            <p className="doc-p px-3">
              A root covers that day&apos;s rows as they stood when it was
              computed. Rows are still updated afterwards by design (a settlement verified on-chain, a
              correction), so an older root describes the ledger as it was then, not as it is. The
              chain is kept by vet402 and not yet fixed anywhere outside it, so it shows whether a
              root you saved was later changed. It does not by itself stop vet402 from editing
              rows. Check the links yourself from{" "}
              <code>/api/v1/observatory/anchors</code> alone: each day&apos;s <code>prevRoot</code> is
              the previous day&apos;s root (<code>cli/verify-anchors.ts</code> checks that and that no
              day is missing). Recomputing a root needs the raw purchase rows, which are not published
              in full. The open-source projection hashes fields <code>export.csv</code> leaves out
              (row id, payer, asset, sub-second time, and the statuses the export omits), so a root
              cannot be rebuilt from the published files.
            </p>
          </details>
        ) : null}

        <h2 className="sec-head">
          <span className="sec-no">6.</span>
          <span>Daily history</span>
        </h2>
        {history.length === 0 ? (
          <p className="doc-p">
            No rolled-up days yet. The daily rollup starts filling this section from its first
            run. The machine-readable series will appear at{" "}
            <a href={`/api/v1/observatory/history?days=${HISTORY_DAYS}`}>
              /api/v1/observatory/history?days={HISTORY_DAYS}
            </a>.
          </p>
        ) : (
          <>
            <p className="doc-p">
              L0 probes per UTC day (upper line) and how many of them measured{" "}
              <em>pass</em> (lower line), all chains combined, {historyDays.length}{" "}
              {historyDays.length === 1 ? "day" : "days"} with data ({historyFirstDay} to{" "}
              {historyLastDay}). Machine-readable, per chain:{" "}
              <a href={`/api/v1/observatory/history?days=${HISTORY_DAYS}`}>
                /api/v1/observatory/history?days={HISTORY_DAYS}
              </a>
              .
            </p>
            <details className="mt-2 border border-hair bg-paper">
              <summary className="cursor-pointer list-none px-3 py-2 text-[0.8125rem] text-brand-deep [&::-webkit-details-marker]:hidden">
                L0 probe time series ({historyDays.length} {historyDays.length === 1 ? "UTC day" : "UTC days"})
              </summary>
              <HistoryChart rows={history} lastRollupAt={historyCoverage.lastRollupAt} />
            </details>
          </>
        )}

        <h2 className="sec-head">
          <span className="sec-no">7.</span>
          <span>Caveats</span>
        </h2>
        <p className="doc-p">
          Figures are computed from days whose catalog fetch was complete; incomplete days
          withhold delisting judgements entirely. Probes cycle through the catalog on a rolling
          schedule, so <em>unverified</em> includes endpoints simply not yet reached. vet402&apos;s
          own listings, when present, pass through the identical pipeline (
          <Link href="/observatory/methodology" className="underline">
            fairness commitments
          </Link>
          ). None of these figures is an assessment of any individual operator.
        </p>
      </article>
    </main>
  );
}