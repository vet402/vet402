import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { DECISIONS_OG_DESCRIPTION, DECISIONS_OG_TITLE } from "@/lib/og/decisions-copy";
import { breadcrumbJsonLd, pageMetadata, webPageJsonLd } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { formatUsdcUnits } from "@/lib/util/usd";
import { getDecisionFeed30Cached, getSpendGuardBacktestCached, withoutReadAt } from "@/lib/observatory/impact-cached-reads";
import { TableScroll } from "@/components/site/TableScroll";
import { WideColumn } from "@/components/site/WideColumn";
import { explorerTxUrl } from "@/lib/observatory/chains";
import { MetricGlossaryLink } from "@/components/observatory/MetricGlossaryLink";
import { DECISIONS_TABLE_INITIAL_ROWS } from "@/lib/public-page-fold";
import { readPublicRecords } from "@/lib/public/records-read";
import { RecordsUnreadNotice } from "@/components/site/RecordsUnreadNotice";

/**
 * /decisions — 実資金の判定台帳（次波①・SPEC20 A4の実装形）。
 * 「拒否デモ」を演出でやらない: ここに流れるのは日次L1が実費で下した
 * 判定そのもの。拒否も、署名して決済されなかった試行も、同じ重みで並ぶ。
 * 2026-09-29 再監査: 決済されなかった試行を「loss / lost」と呼んでいた。チェーン上の送金が無い
 * （export.csv に tx_hash が無い）ので、額は「賭けた額」であって失った額ではない。
 */

export const metadata: Metadata = pageMetadata({
  title: DECISIONS_OG_TITLE,
  description: DECISIONS_OG_DESCRIPTION,
  path: "/decisions",
  perRouteOgImage: true,
});

// NOT CACHED, ON PURPOSE (2026-10-31). This used to be `revalidate = 600`. The root layout reads headers()
// for the CSP nonce, a Dynamic API that forces per-request rendering, so the build has listed /decisions as
// dynamic ("ƒ") and the number never took effect (same cleanup as /observatory/e/[id]/page.tsx).
export const dynamic = "force-dynamic";

const DECISION_LABEL: Record<string, string> = {
  refused_price_mismatch: "REFUSED: wall demanded more than declared",
  refused_payto_mismatch: "REFUSED: wall named a payee other than the declared one",
  refused_payto_operator_self: "REFUSED: wall named vet402's own receiving address",
  refused_over_cap: "REFUSED: price over hard cap",
  refused_wall_unpayable: "REFUSED: wall not machine-payable",
  paid_settled: "PAID: settled, receipt on-chain",
  paid_delivered_no_receipt: "PAID: delivered, no receipt",
  paid_settlement_claim_unverifiable: "PAID: settlement claim not verifiable",
  paid_settlement_claim_unverified: "PAID: settlement claim not yet re-read on-chain",
  paid_settlement_claim_refuted: "PAID: settlement claim refuted on-chain",
  paid_no_settlement: "PAID: signed, did not settle (no confirmed transfer)",
};


/** 見出し・本文・API リンクが同じ窓を指すように 1 箇所で持つ。 */
const DECISION_WINDOW_DAYS = 30;

export default async function DecisionsPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  // 2026-10-31 SEO: this page carried no structured data. BreadcrumbList and WebPage, from the same title and description.
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Decisions", path: "/decisions" },
  ]);
  const webPage = webPageJsonLd({ name: "Decisions", description: DECISIONS_OG_DESCRIPTION, path: "/decisions" });
  const feedContainerRead = await readPublicRecords(() => getDecisionFeed30Cached());
  const feedUnread = !feedContainerRead.ok;
  const feed = feedContainerRead.ok ? withoutReadAt(feedContainerRead.value) : null;
  const asOf = feedContainerRead.ok
    ? feedContainerRead.value.readAt.slice(0, 16).replace("T", " ") + " UTC"
    : "";
  // 見出しの 3 つに入らない判定（受領証なしと、未確定の決済の主張）。行から数えず合計から出す。
  const otherDecisions = feed
    ? Math.max(0, feed.totalDecisions - feed.totals.refused - feed.totals.paidSettled - feed.totals.paidNoSettlement)
    : 0;
  const backtestRead = await readPublicRecords(() => getSpendGuardBacktestCached().then(withoutReadAt));
  const backtestUnread = !backtestRead.ok;
  const backtest = backtestRead.ok ? backtestRead.value : null;
  const decisionRowsInitial = feed?.rows.slice(0, DECISIONS_TABLE_INITIAL_ROWS) ?? [];
  const decisionRowsFolded = feed ? feed.rows.slice(DECISIONS_TABLE_INITIAL_ROWS) : [];

  const renderDecisionRow = (r: (typeof decisionRowsInitial)[number] | (typeof decisionRowsFolded)[number], i: number) => (
    <tr key={`${r.at}-${i}`}>
      <td className="whitespace-nowrap text-brand-lift">{r.at.slice(0, 16).replace("T", " ")}</td>
      <td className="max-w-[12rem] text-brand sm:max-w-[18rem]">
        <Link prefetch={false}
          href={`/observatory/e/${r.endpointId}`}
          className="block truncate underline"
          title={r.resourceKey}
        >
          {r.resourceKey}
        </Link>
      </td>
      <td
        className={r.decision.startsWith("refused_") ? "font-semibold text-brand-deep" : "text-brand"}
      >
        {DECISION_LABEL[r.decision] ?? r.decision}
      </td>
      <td className="num">{formatUsdcUnits(r.amountUnits)}</td>
      <td className="whitespace-nowrap text-brand-lift">
        {r.txHash ? (
          (() => {
            const url = explorerTxUrl(r.network, r.txHash);
            const short = `${r.txHash.slice(0, 10)}…${r.txHash.slice(-4)}`;
            return url ? (
              <a href={url} className="underline" rel="noopener noreferrer">
                <code>{short}</code>
              </a>
            ) : (
              <code title={r.txHash}>{short}</code>
            );
          })()
        ) : (
          "-"
        )}
      </td>
    </tr>
  );

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }} />
      <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(webPage) }} />
      <article className="sheet sheet-wide">
        <WideColumn />
        <div className="page-meta">
          <div className="page-meta-col">
            <span>Register: pay-or-refuse decisions (last {DECISION_WINDOW_DAYS} days)</span>
            {/* 2026-09-04 外部監査 E・P0-4: この 3 つの数は "last 30 days" と名乗りながら
                LIMIT 200 で切ったあとの行を数えていた。合計は窓全体を SQL で数える。 */}
            {feed ? (
              <span>
                <MetricGlossaryLink id="decisions-totals-refused" className="underline" />:{" "}
                <span className="text-signal">{feed.totals.refused.toLocaleString()}</span> ·{" "}
                <MetricGlossaryLink id="decisions-totals-paidSettled" className="underline" />:{" "}
                <span className="text-signal">{feed.totals.paidSettled.toLocaleString()}</span> ·{" "}
                <MetricGlossaryLink id="decisions-totals-paidNoSettlement" className="underline" />:{" "}
                <span className="text-signal">{feed.totals.paidNoSettlement.toLocaleString()}</span>
              </span>
            ) : null}
          </div>
          <div className="page-meta-col">
            <span>vet402</span>
            <span>
              <Link href="/observatory" className="underline">
                Observatory
              </Link>
              {" · "}
              <Link href="/observatory/state" className="underline">
                State of x402
              </Link>
            </span>
            <span>Machine: /api/v1/observatory/decisions</span>
          </div>
        </div>

        <h1 className="page-title mt-8">Decisions</h1>
        {feedUnread ? (
          <RecordsUnreadNotice className="doc-p" />
        ) : (
          <p className="doc-p text-brand-lift">as of {asOf}</p>
        )}
        <div className="mt-8 flex flex-col gap-1 sm:flex-row sm:gap-0">
          <p className="shrink-0 text-brand-deep sm:w-[10ch]">Abstract</p>
          <p className="min-w-0 max-w-[62ch] text-brand">
            An agent&apos;s hardest question is <em>pay or don&apos;t pay</em>. This register is
            how vet402 answers it every day with its own funds: walls that demanded more than
            they declared were <strong>refused before signing</strong>; walls that passed the
            gates were paid, and the outcome (settled on-chain or not) is published with the
            same weight. An attempt that did not settle has no confirmed transfer on-chain, so its
            amount is what was put at stake, not money lost. Nothing here is simulated.
            {backtestUnread ? null : backtest ? (
              <>
                {" "}Across the whole ledger, {backtest.avoided.count.toLocaleString()} of{" "}
                {backtest.attemptsTotal.toLocaleString()} signed attempts with a final outcome carried a
                prior published failure signal and did not settle ({formatUsdcUnits(backtest.avoided.spentUnits)}{" "}
                signed and put at stake, with no confirmed transfer), while {backtest.forgone.count.toLocaleString()}{" "}
                signalled attempts settled anyway ({formatUsdcUnits(backtest.forgone.spentUnits)}). An
                agent honoring the signals skips both: the attempts that went nowhere and the ones
                that would have worked.
              </>
            ) : null}
          </p>
        </div>

        {feed ? (
        <>
        <h2 className="sec-head">
          <span className="sec-no">1.</span>
          <span>The register</span>
        </h2>
        <p className="doc-p">
          The three counts in the header are part of the {DECISION_WINDOW_DAYS}-day window of{" "}
          {feed.totalDecisions.toLocaleString()} decisions.
          {otherDecisions > 0 ? (
            <>
              {" "}
              The other {otherDecisions.toLocaleString()} are paid with no receipt (
              {feed.totals.paidNoReceipt.toLocaleString()}) or carry a settlement claim vet402 has not
              confirmed on-chain ({(otherDecisions - feed.totals.paidNoReceipt).toLocaleString()}).
            </>
          ) : null}
          {feed.totalDecisions > feed.rows.length ? (
            <>
              {" "}
              The table below shows the newest {feed.rows.length.toLocaleString()} of them; the full
              window is at{" "}
              <a href={`/api/v1/observatory/decisions?days=${DECISION_WINDOW_DAYS}`} className="underline">
                /api/v1/observatory/decisions
              </a>
              , and the whole ledger at <code>/api/v1/observatory/export.csv</code>.
            </>
          ) : (
            " Every decision in the window is in the table below."
          )}
        </p>
        {feed.rows.length === 0 ? (
          <p className="doc-p">No decisions in this window.</p>
        ) : (
          <TableScroll label="Pay-or-refuse decisions, newest first">
            <table className="fact-table">
              <caption className="sr-only">Pay-or-refuse decisions, newest first</caption>
              <thead>
                <tr>
                  <th scope="col">When (UTC)</th>
                  <th scope="col">Endpoint</th>
                  <th scope="col">Decision</th>
                  <th scope="col" className="num">
                    At stake
                  </th>
                  <th scope="col">Receipt</th>
                </tr>
              </thead>
              <tbody>
                {decisionRowsInitial.map((r, i) => renderDecisionRow(r, i))}
              </tbody>
            </table>
          </TableScroll>
        )}
        {feed.rows.length > 0 && decisionRowsFolded.length > 0 ? (
          <details className="mt-3 border border-hair bg-paper">
            <summary className="cursor-pointer list-none px-3 py-2 text-[0.8125rem] text-brand-deep [&::-webkit-details-marker]:hidden">
              Show all {feed.rows.length.toLocaleString()} decisions in this table ({decisionRowsFolded.length}{" "}
              more rows)
            </summary>
            <TableScroll label="Pay-or-refuse decisions, continued">
              <table className="fact-table">
                <caption className="sr-only">Pay-or-refuse decisions, continued</caption>
                <thead>
                  <tr>
                    <th scope="col">When (UTC)</th>
                    <th scope="col">Endpoint</th>
                    <th scope="col">Decision</th>
                    <th scope="col" className="num">
                      At stake
                    </th>
                    <th scope="col">Receipt</th>
                  </tr>
                </thead>
                <tbody>
                  {decisionRowsFolded.map((r, i) => renderDecisionRow(r, i + DECISIONS_TABLE_INITIAL_ROWS))}
                </tbody>
              </table>
            </TableScroll>
          </details>
        ) : null}
        </>
        ) : null}

        <h2 className="sec-head">
          <span className="sec-no">2.</span>
          <span>Definitions</span>
        </h2>
        {feedUnread ? <RecordsUnreadNotice className="doc-p" /> : feed ? <p className="doc-p">{feed.definition}</p> : null}
        {/* 2026-09-29 敵対的監査 4 周目: 本文の avoided / forgone の定義（分母の status）を頁に出す。 */}
        {backtestUnread ? (
          <RecordsUnreadNotice className="doc-p" />
        ) : backtest ? (
          <p className="doc-p">
            Signal backtest (<code>/api/v1/observatory/backtest</code>): {backtest.definition}
          </p>
        ) : null}
      </article>
    </main>
  );
}