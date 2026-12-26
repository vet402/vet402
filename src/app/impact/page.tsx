import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { IMPACT_OG_DESCRIPTION, IMPACT_OG_TITLE } from "@/lib/og/impact-copy";
import { pageMetadata, breadcrumbJsonLd, citeAs, webPageJsonLd } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { SITE_URL } from "@/lib/site-url";
import { formatUsdcUnits } from "@/lib/util/usd";
import {
  getImpactHeadlineCached,
  getSpendGuardBacktestCached,
  getDecisionFeed30Cached,
  getImpactAnchorsCached,
  getLatestSettledReceipts5Cached,
  withoutReadAt,
} from "@/lib/observatory/impact-cached-reads";
import { isRecordsUnread, readRecord } from "@/lib/public/records-read";
import { PublicRecordsFailedPage } from "@/components/site/PublicRecordsFailedPage";
import { explorerTxUrl } from "@/lib/observatory/chains";
import { WideColumn } from "@/components/site/WideColumn";
import { TableScroll } from "@/components/site/TableScroll";
import { MetricGlossaryLink } from "@/components/observatory/MetricGlossaryLink";

/**
 * /impact — 公共財としての貢献を1ページで（SPEC20 A9・GTM Month1）。
 *
 * 新しい数字は作らない: 既存の公開リーダーを合成し、助成金/ハッカソン
 * 審査員が「エコシステムへ何を無償で供給しているか」を1画面・全て検証可能
 * リンク付きで読めるようにするだけ。主張は分母付きの事実に限る。
 */

export const metadata: Metadata = pageMetadata({
  title: IMPACT_OG_TITLE,
  description: IMPACT_OG_DESCRIPTION,
  path: "/impact",
  perRouteOgImage: true,
});

export const revalidate = 900;


async function settledRead<T>(p: Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> {
  try {
    return { ok: true, value: await p };
  } catch {
    return { ok: false };
  }
}

export default async function ImpactPage() {
  // stats と coverage は 1 つの読み（同じ段落に並ぶので同じ時点の数にする）。失敗したら頁ごと落とすのは変更前と同じ。
  // 残り 4 つは失敗しても頁を出す（変更前の .catch と同じ値に倒す）。全部を 1 段で並列に読む。
  const [headlineRead, backtestR, decisionsR, anchorsR, receiptsR] = await Promise.all([
    readRecord(() => getImpactHeadlineCached()),
    settledRead(getSpendGuardBacktestCached()),
    settledRead(getDecisionFeed30Cached()),
    settledRead(getImpactAnchorsCached()),
    settledRead(getLatestSettledReceipts5Cached()),
  ]);
  if (isRecordsUnread(headlineRead)) return <PublicRecordsFailedPage title="Impact" />;
  const headline = headlineRead;
  const { stats, coverage } = headline;
  const backtest = backtestR.ok ? withoutReadAt(backtestR.value) : null;
  const decisions = decisionsR.ok ? withoutReadAt(decisionsR.value) : null;
  const receipts = receiptsR.ok ? receiptsR.value.rows : [];
  const latestAnchor = (anchorsR.ok ? anchorsR.value.rows : [])[0] ?? null;
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const drawnAt = headline.readAt;
  const retrievedOn = headline.readAt.slice(0, 10);
  const webPage = webPageJsonLd({
    name: "Impact",
    description: IMPACT_OG_DESCRIPTION,
    path: "/impact",
    isBasedOn: `${SITE_URL}/observatory/state`,
  });
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Impact", path: "/impact" },
  ]);

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet sheet-wide">
        <WideColumn />
        <script
          type="application/ld+json"
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: safeJsonLd(webPage) }}
        />
        <script
          type="application/ld+json"
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }}
        />
        <div className="page-meta">
          <div className="page-meta-col">
            <span>Public-good contribution, verifiable</span>
          </div>
          <div className="page-meta-col">
            <span>vet402</span>
            <span>
              <Link href="/observatory/state" className="underline">
                State of x402
              </Link>
              {" · "}
              <Link href="/decisions" className="underline">
                Decisions
              </Link>
            </span>
            <span>Every figure links to its API</span>
          </div>
        </div>

        <h1 className="page-title mt-8">Impact</h1>
        <p className="mt-3 max-w-[62ch] text-brand">
          x402 agent payment measurements, each figure linked to its API. Chain counts are on{" "}
          <Link href="/x402/chains" className="doc-link">
            x402 and MPP payments by chain
          </Link>
          .
        </p>
        <p className="doc-p">{citeAs("observatory", `${SITE_URL}/api/v1/observatory/state`, retrievedOn)}</p>
        <div className="mt-8 flex flex-col gap-1 sm:flex-row sm:gap-0">
          <p className="shrink-0 text-brand-deep sm:w-[10ch]">Abstract</p>
          <p className="min-w-0 max-w-[62ch] text-brand">
            {/* 2026-11-08: what exists comes first. How the hash chain is kept, and what it can and
                cannot show, is stated in full in §4 (moved, not removed). */}
            vet402 measures the x402 agent-payment economy by <strong>actually buying from it</strong>,
            and publishes every result. The data is open under CC BY 4.0, the code is MIT, and the
            purchase ledger carries a daily hash-chain root. This page states the contribution as
            numbers. Every number below links to the endpoint that produces it, so you can check it
            rather than trust it. How the chain is kept, and what it can and cannot show, is in §4.
          </p>
        </div>

        <h2 className="sec-head">
          <span className="sec-no">1.</span>
          <span>Coverage of the ecosystem</span>
        </h2>
        <p className="doc-p">
          <strong>{stats.totalEndpoints.toLocaleString()}</strong>{" "}
          <MetricGlossaryLink id="totalEndpoints" className="underline" />;{" "}
          <strong>{stats.activeEndpoints.toLocaleString()}</strong>{" "}
          <MetricGlossaryLink id="activeEndpoints" className="underline" />, meaning vet402 has not closed the record
          {stats.latestSnapshot ? (
            <>
              . The latest full read of the CDP x402 Bazaar saw{" "}
              <strong>{stats.latestSnapshot.fetchedCount.toLocaleString()}</strong> listings.
            </>
          ) : (
            "."
          )}{" "}
          {coverage.pct === null ? (
            "Coverage is starting up."
          ) : (
            <>
              <strong>{coverage.measuredLast7d.toLocaleString()}</strong> of the{" "}
              <strong>{coverage.activeEndpoints.toLocaleString()}</strong> active records (
              <strong>{coverage.pct}%</strong>) carry an independent L0 measurement from the last 7 days (
              <MetricGlossaryLink id="coverage7d-measuredLast7d" className="underline">
                checked in the last 7 days
              </MetricGlossaryLink>
              ). That is the
              machine definition of &quot;under regular verification&quot;. This page read that share at {drawnAt}. The
              response at /api/v1/observatory/state carries its own retrievedAt.
            </>
          )}{" "}
          {/* API route, not a page: a plain anchor avoids an RSC prefetch that answers 400. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a href="/api/v1/observatory/state" className="underline">
            /api/v1/observatory/state
          </a>
        </p>

        <h2 className="sec-head">
          <span className="sec-no">2.</span>
          <span>Real purchases, published with evidence</span>
        </h2>
        <p className="doc-p">
          <strong>{stats.l1.attempts.toLocaleString()}</strong>{" "}
          <MetricGlossaryLink id="l1-attempts" className="underline">
            paid attempts
          </MetricGlossaryLink>{" "}
          went to <strong>{stats.l1.endpointsAttempted.toLocaleString()}</strong>{" "}
          <MetricGlossaryLink id="l1-endpointsAttempted" className="underline">
            endpoints
          </MetricGlossaryLink>
          , and <strong>{stats.l1.settled.toLocaleString()}</strong> of them are{" "}
          <MetricGlossaryLink id="l1-settled" className="underline">
            settled purchases
          </MetricGlossaryLink>
          . Of those settled purchases,{" "}
          {(stats.l1.settled - stats.l1.settledLateLinked - stats.l1.settledCircleGateway).toLocaleString()} carry a
          transaction the seller named in its own settlement receipt. {stats.l1.settledLateLinked.toLocaleString()}{" "}
          carry a transaction the seller did not name, which vet402&apos;s own settlements index found afterwards (
          <MetricGlossaryLink id="l1-settledLateLinked" className="underline">
            index-linked
          </MetricGlossaryLink>
          ). {stats.l1.settledCircleGateway.toLocaleString()} carry a Circle Gateway batch transaction, which can
          settle many payments at once (
          <MetricGlossaryLink id="l1-settledCircleGateway" className="underline">
            via Circle Gateway
          </MetricGlossaryLink>
          ). By endpoint, {stats.l1.endpointsSettledSellerReceipt.toLocaleString()} endpoints have at least one
          seller-named receipt (
          <MetricGlossaryLink id="l1-endpointsSettledSellerReceipt" className="underline">
            settled by seller receipt
          </MetricGlossaryLink>
          ) and {stats.l1.endpointsSettledIndexOnly.toLocaleString()} have none (
          <MetricGlossaryLink id="l1-endpointsSettledIndexOnly" className="underline">
            no seller receipt
          </MetricGlossaryLink>
          ). For those, the settlements index found the transfers or Circle&apos;s Gateway API named the batch.
          Settled attempts and attempts that did not settle are published with the same weight. Each endpoint gets a
          receipt series, transaction hashes included, in{" "}
          <a href="/api/v1/observatory/export.csv" className="underline">
            export.csv
          </a>
          .{" "}
          L1 counts as reported by{" "}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a href="/api/v1/observatory/state" className="underline">
            /api/v1/observatory/state
          </a>
          .
        </p>
        {/* 2026-09-04 監査 E: 「attempts」は API ごとに定義が違い 4 値あった。この頁の数字は
            state API の l1.attempts / l1.settled だけを引く。出所と定義を数字の隣に書く。 */}
        <p className="doc-note mt-3 max-w-[62ch]">
          Names and fields:{" "}
          <Link href="/observatory/glossary" className="underline">
            metrics glossary
          </Link>
          . The CSV export applies its own row definition and can count differently.
        </p>
        {/* 2026-09-02 監査 F4: このページに tx ハッシュが 0 本だった。「受領証がある」が
            主張なら、受領証そのものへ 1 クリックで着けなければならない。既存の数字の
            出所は変えず、直近 5 件を本文に載せる。 */}
        {receipts.length > 0 && (
          <>
            {/* 2026-09-29 監査 5 周目: この表は「Latest settled receipts」と呼び、vet402 の索引が見つけた取引
                （売り手のレシートは返っていない）も「Receipt」と並べていた。表は settled の取引で、誰がその取引を
                名指したか（export の settlement_source）を列で出す。 */}
            <p className="doc-caption mt-6">Latest settled transactions</p>
            <p className="doc-note mt-2 max-w-[62ch]">
              Transfers vet402 re-read on-chain, not a list of seller receipts. <strong>Named by</strong>{" "}
              says who pointed at the transaction: the seller&apos;s own settlement receipt, or
              vet402&apos;s settlements index when the seller returned no receipt (
              <code>settlement_source</code> in the export).
            </p>
            <TableScroll label="Latest settled transactions, newest first">
              <table className="fact-table">
                <caption className="sr-only">Latest settled transactions, newest first</caption>
                <thead>
                  <tr>
                    <th scope="col">Attempted (UTC)</th>
                    <th scope="col">Endpoint</th>
                    <th scope="col">Transaction</th>
                    <th scope="col">Named by</th>
                    <th scope="col" className="num">
                      Amount
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {receipts.map((r) => {
                    const url = explorerTxUrl(r.network, r.txHash);
                    const short = `${r.txHash.slice(0, 10)}…${r.txHash.slice(-4)}`;
                    return (
                      <tr key={`${r.endpointId}-${r.txHash}`}>
                        <td className="whitespace-nowrap text-brand-lift">
                          {r.at.slice(0, 16).replace("T", " ")}
                        </td>
                        <td className="break-all">
                          <Link prefetch={false} href={`/observatory/e/${r.endpointId}`} className="underline">
                            {r.resourceKey}
                          </Link>
                        </td>
                        <td className="whitespace-nowrap">
                          {url ? (
                            <a href={url} className="underline" rel="noopener noreferrer">
                              <code>{short}</code>
                            </a>
                          ) : (
                            <code title={r.txHash}>{short}</code>
                          )}
                        </td>
                        <td className="whitespace-nowrap">
                          {r.settlementSource === "vet402_index" ? "vet402's index (no seller receipt)" : "seller's receipt"}
                        </td>
                        <td className="num">{formatUsdcUnits(r.amountUnits)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableScroll>
          </>
        )}

        {decisions && (
          <>
            <h2 className="sec-head">
              <span className="sec-no">3.</span>
              <span>What an agent skips by reading the signals</span>
            </h2>
            <p className="doc-p">
              In the last 30 days vet402 <strong>refused {decisions.totals.refused.toLocaleString()}</strong> of{" "}
              {decisions.totalDecisions.toLocaleString()} decisions before signing (overcharging or
              unpayable walls) and published every one of them.
              {backtest && (
                <>
                  {" "}Across the whole ledger, {backtest.avoided.count.toLocaleString()} of{" "}
                  {backtest.attemptsTotal.toLocaleString()} signed attempts with a final status carried a
                  prior public failure signal and <strong>did not settle</strong> (
                  {formatUsdcUnits(backtest.avoided.spentUnits)} signed and put at stake with no confirmed
                  transfer on-chain: exposure an agent honoring the signals would not have taken, not money
                  lost), while {backtest.forgone.count.toLocaleString()} signalled attempts settled anyway and would have been
                  skipped too (definition:
                  signed attempts preceded by a public failure signal, a subset of the attempts in §2 that leaves
                  out rows still awaiting on-chain verification (<code>settle_claimed</code>) and rows from the window when
                  vet402&apos;s own payer wallet was out of USDC (<code>payer_unfunded</code>), from{" "}
                  <code>/api/v1/observatory/backtest</code>; &ldquo;attempts with a final status&rdquo; here is not
                  the denominator of the delivery rate on{" "}
                  <Link href="/observatory/state" className="underline">
                    /observatory/state
                  </Link>
                  , which also leaves out the attempts held by vet402).
                </>
              )}{" "}
              {/* API route, not a page: a plain anchor avoids an RSC prefetch that answers 400. */}
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
              <a href="/api/v1/observatory/decisions" className="underline">
                /decisions
              </a>
            </p>
          </>
        )}

        <h2 className="sec-head">
          <span className="sec-no">4.</span>
          <span>Integrity: an operator-kept hash chain</span>
        </h2>
        <p className="doc-p">
          {latestAnchor ? (
            <>
              The purchase ledger is a daily hash chain. Latest root ({latestAnchor.day}):{" "}
              <code>{latestAnchor.rootHash.slice(0, 16)}…</code> over that day&apos;s{" "}
              {latestAnchor.entryCount.toLocaleString()} entries. A root covers that day&apos;s rows as
              they stood when it was computed (the latest day is recomputed while late rows arrive).
              Rows are still updated after that by design, for example a claimed settlement verified
              on-chain or a correction, so an older root describes the ledger as it was then, and
              today&apos;s rows are not expected to reproduce it; published status changes are listed
              in <Link href="/corrections" className="underline">/corrections</Link>. From the public API alone a third party can check that each day&apos;s root
              links to the previous day&apos;s and that no day is missing (<code>cli/verify-anchors.ts</code>).
              Recomputing a root itself needs the raw purchase rows, and those are not published in
              full: the open-source projection (<code>src/lib/observatory/anchors.ts</code>) hashes
              fields <code>export.csv</code> leaves out: the row id, the payer, the asset, sub-second
              times, and the statuses the export omits. The entry count is the rows that anchor
              hashed, which is not the attempt count in §2.{" "}
              {latestAnchor.anchoredTx ? (
                <>
                  That root is also fixed outside vet402 in transaction{" "}
                  <code>{latestAnchor.anchoredTx.slice(0, 16)}…</code>.
                </>
              ) : (
                <>
                  The chain is kept by the operator and is not yet fixed anywhere outside vet402
                  (the <code>anchoredTx</code> field is empty), so the operator could still
                  recompute the whole chain. A reader who saves a root today can detect that later.
                </>
              )}
            </>
          ) : (
            "The purchase ledger is a daily hash chain. Anchoring begins with the first anchored day."
          )}{" "}
          {/* API route, not a page: a plain anchor avoids an RSC prefetch that answers 400. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a href="/api/v1/observatory/anchors" className="underline">
            /anchors
          </a>
        </p>

        <h2 className="sec-head">
          <span className="sec-no">5.</span>
          <span>What is free, and reproducible</span>
        </h2>
        <p className="doc-p">
          All measurement surfaces above are key-less and public. The verification stack is MIT and
          self-hostable (<code>docker compose up</code>), and anyone can reproduce a probe or see
          exactly what a buyer would sign without signing anything:{" "}
          <a className="underline" href="https://github.com/vet402/vet402">
            source
          </a>{" "}
          (<code>cli/</code>). The TypeScript SDK (<code>@vet402/sdk</code>) and the MCP server
          (<code>@vet402/mcp-server</code>) are published on npm. A Python SDK exists in the
          repository but is not yet published to PyPI, and the LangChain, ElizaOS and
          solana-agent-kit integrations are example code in the repository&apos;s{" "}
          <code>examples/</code>, not packages. See the{" "}
          <Link href="/docs/api" className="underline">
            API reference
          </Link>
          . The operating model is stated openly at{" "}
          <Link href="/operations" className="underline">
            /operations
          </Link>
          .
        </p>
      </article>
    </main>
  );
}