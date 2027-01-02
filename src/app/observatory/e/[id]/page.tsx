import { Fragment } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { endpointHasL0Probe, endpointL0OfferBadge } from "@/lib/badge/l0-offer-badge";
import {
  RECEIPT_BADGE_HEIGHT,
  endpointReceiptBadge,
  receiptBadgeEmbedStaleClause,
  receiptBadgeWidth,
} from "@/lib/badge/receipt-badge";
import { amountText, ledgerAmountOf } from "@/lib/answer-summary/amount";
import { recordHostCrosslinkSentence } from "@/lib/sellers/record-host-crosslink";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { pageMetadata, breadcrumbJsonLd } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { TableScroll } from "@/components/site/TableScroll";
import CodeBlock from "@/components/docs/CodeBlock";
import { SITE_URL } from "@/lib/site-url";
import { getRecordPageDataCached } from "@/lib/observatory/record-page-cached-reads";
import { withReadBatching } from "@/lib/db/read-batch";
import { explorerTxUrl, receiptNetwork, paymentChainLabel } from "@/lib/observatory/chains";
import RecordSubscribe from "@/components/site/RecordSubscribe";
import { BlockFixSection } from "@/components/site/BlockFixSection";
import { SellerVerdictCard } from "@/components/site/verdict/SellerVerdictCard";
import { blockFixDeadline, readBlockFixes } from "@/lib/observatory/block-fix-read";
import { readRecordPageCheck, siblingPurchaseListingIdFromCheck } from "@/lib/verdict/record-page-check";
import { declaredUsdcAmount } from "@/lib/verdict/card-data";
import { VerdictWord, ProbeTimeline, SettleGauge, type L0Verdict } from "@/components/site/Figures";
import { WideColumn } from "@/components/site/WideColumn";
import { recordPageHeading, recordPageNoindex, recordRowKey } from "@/lib/sellers/board";
import { HELD_GLOSS, STATUS_GLOSS } from "@/lib/sellers/fix-modes";
import { DISPUTE_NO_PURCHASE, RECORD_DISPUTE_ANCHOR, UNDER_RECHECK, WhoseSide } from "@/components/site/sellers/SellersViews";
import { formDisputeReprobeOf, recordPageDisputeText } from "@/lib/observatory/dispute-ack";
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from "@/lib/support";
import { isPathTemplate } from "@/lib/observatory/path-template";
import { OPERATOR_LISTINGS_FILE, OPERATOR_LISTINGS_URL, OPERATOR_SOURCE, OPERATOR_SOURCE_NOTE } from "@/lib/observatory/operator-listings";
import { l0ProbeScheduleLabel } from "@/lib/observatory/l0-schedule";
import { purchaseShownAsWithdrawn, WITHDRAWN_FROM_CATALOG, withdrawnFromCatalogSentence, withdrawnL0FailNote } from "@/lib/observatory/l0-verdict";
import { metricNameById } from "@/lib/observatory/metrics-glossary";
import { L1_WINDOW_DAYS } from "@/lib/decision/rules";
import { L2_EXAMPLE_KEYS_CONDITION_TEXT } from "@/lib/decision/rules-text";
import { L2_MATCH_NO_REQUIRED_KEYS_GLOSS } from "@/lib/observatory/l2-check";
import { STAGE_DEFINITIONS, type PurchaseStageKey } from "@/lib/observatory/purchase-stage";
import {
  RETEST_LABELS_UNAVAILABLE_SENTENCE,
  sellerRetestLabelSentence,
} from "@/lib/observatory/seller-retest-public";
import { isRecordsUnread, readRecord } from "@/lib/public/records-read";
import { PublicRecordsFailedPage } from "@/components/site/PublicRecordsFailedPage";

/**
 * /observatory/e/[id] — one endpoint's full fact history (design §5).
 *
 * Lives under /observatory/e/ so the dynamic segment can never shadow the
 * static siblings (/observatory/state, /methodology): on 2026-08-14 the
 * vet402.com edge matched /observatory/state into [id] (deployment URL did
 * not — a host-dependent router quirk), and the uuid guard turned the page
 * into a 404. Separating the namespaces removes the whole collision class.
 *
 * Every published fail travels with its evidence: timestamp, HTTP status,
 * reason code, latency. Delisting events carry their before/after values.
 * This page is the evidence locker the register links into.
 *
 * NO loading.tsx FOR THIS SEGMENT, DELIBERATELY (2026-08-26 L2 UX audit #7 —
 * ソフト404修正). Do not add one back without re-testing the fix below. A
 * `loading.tsx` anywhere in this route's ancestor chain — this segment's own,
 * OR the parent /observatory/loading.tsx (also removed for the same reason;
 * see its absence) — wraps this page in an automatic <Suspense> boundary.
 * Reproduced with `next build && next start` (no DB configured; a
 * non-existent id short-circuits before any DB call, so this needed no
 * secrets): with that boundary present, Next starts streaming an optimistic
 * 200 shell before the async component reaches `notFound()`, and the HTTP
 * status can never be corrected afterward — the rendered body eventually
 * shows "Not Found" but curl/uptime checks/crawlers see 200. Confirmed by
 * elimination: /blog/[slug] (no loading.tsx anywhere in its chain) already
 * returns a true 404 for a missing post; restoring either loading.tsx here
 * reproduces the bug again — removing both is necessary AND sufficient
 * (verified with `next build && next start` for every combination). The
 * `notFound()` call added to generateMetadata below is a separate, smaller
 * fix on top: on its own it does not correct the HTTP status, but it stops
 * the <head> (title/description) from showing a generic "Endpoint" label
 * for an id that does not exist.
 */

// NOT CACHED, ON PURPOSE (2026-08-26 L2 UX audit residual). This used to be
// `revalidate = 600`. This page calls `headers()` (for the CSP nonce), a
// Dynamic API that already forces per-request rendering — the build has
// always classified this route as dynamic ("ƒ"), so the number never took
// effect (same dead-config shape already fixed once in
// /payee/[address]/page.tsx). Declaring the route's real cardinality is a
// cleanup, not the 404 fix below — see the `notFound()` call in
// generateMetadata for that.
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }>; searchParams?: Promise<{ purchase?: string | string[] }> };

/** 払った額の読み方。資産を知っている時はその名で言い、分からない時は USDC と言わない。 */
function paidAmountNote(network: string | null, asset: string | null, units: string, usdText: string | null): string {
  const known = network ? ledgerAmountOf(network, asset, units) : null;
  if (known) return ` (${amountText(known)})`;
  if (!usdText) return "";
  const symbol = asset?.split(":")[0] ?? "";
  return ` (≈ ${usdText}${/^[A-Z]{3,10}$/.test(symbol) ? ` in ${symbol}` : ""})`;
}

/** 売り手頁の「Dispute this purchase」が渡す購入の時刻（?purchase=ISO8601 UTC 秒まで）。形が違えば null。 */
function purchaseParam(v: string | string[] | undefined): string | null {
  const x = Array.isArray(v) ? v[0] : v;
  return typeof x === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(x) ? x : null;
}

/** 表の用語の 1 文の説明（その場で読めるように・2026-09-29 第4巡）。 */
const TIER_GLOSS = {
  nonce: "the on-chain re-read matched the one-time value stored for that purchase, so the transaction is the one for this purchase. Stellar is not in this count",
  amountPayee: "the on-chain re-read matched payer, payee, amount and asset and did not bind a one-time value (rows before 2026-09-04, and Stellar)",
} as const;

const L2_GLOSS: Readonly<Record<string, string>> = {
  not_checked: "not checked: the paid request did not answer 200, so there was no response to check against the listing's output schema",
  no_declaration: `the listing's output schema gave vet402 nothing to check this response against (no schema, a schema with no required keys and no example properties, or example properties with a content type that is not JSON). An output example in the 402 (extensions.bazaar.info.output.example) counts as a declaration. When the catalog also declares an output, vet402 looks for each top-level key of the example in the response. When it does not, vet402 checks that the response is a JSON object or array, and the record page reads match (no required keys). An example shows one answer and is not a required mark. ${L2_EXAMPLE_KEYS_CONDITION_TEXT}`,
  match: "the response parsed as JSON and had each key the declaration marks as required",
  "match (no required keys)": L2_MATCH_NO_REQUIRED_KEYS_GLOSS,
  mismatch: "the content type was not JSON although the listing marks required keys, or the body read in full did not parse as JSON, was JSON but not an object or array, or lacked a key the listing marks as required or a top-level key of the output example in the 402",
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const data = await withReadBatching(async () => await getRecordPageDataCached(id));
  // 2026-08-26 (L2 UX監査 #7 ソフト404修正): 本体の修理は上のファイル先頭コメント
  // の通り loading.tsx を2箇所とも置かないこと（実測で必要十分と確認済み——
  // これ単独で HTTP 404 は直る）。ここで notFound() を早めに呼ぶのはその上の
  // 上乗せ: generateMetadata 単独では ステータスは直らない（loading.tsx が
  // 残っている状態で実測して確認済み）が、<head> がストリーミング開始前に
  // 確定する関数なので、ここで判定しておけば「存在しないIDにも関わらず
  // 見出しが "Endpoint" のまま」というメタデータのズレを避けられる。
  if (!data) notFound();
  const { detail, sides } = data;
  const name = detail.endpoint.resourceKey;
  // 2026-09-29 第4巡: 表題は中身（L0 のプローブと L1 の購入）に合わせる。読めなければ noindex に倒す。
  // 2026-09-29 第5巡: 届かなかった L1 の行（vet402 の側・not sorted・照合待ち・not bought を含む）を載せる記録頁は、
  // 売り手頁（/sellers/[host]・noindex）の noindex を外すまで noindex（売り手頁と同じ語で L1 の失敗が載るため）。
  // sitemap-observatory.xml も同じ条件で外す。L0 のプローブだけの頁・全部 delivered の頁は従来どおり。
  // 2026-09-29 第6巡（弁護士の条件 2）: 最新の公開 L0 判定が pass でない頁も noindex（個人名入りのホストの fail の
  // 記録頁を検索に出さない）。規則は board.ts の recordPageNoindex（sitemap は最新のプローブが pass の出品だけを載せる）。
  return pageMetadata({
    title: `${name}: x402 purchase and probe record`,
    description: `Paid purchases and probe history for ${name}: what vet402 paid, what came back, whose side a failure was on, and the 402 measurements with timestamps and reason codes.`,
    path: `/observatory/e/${id}`,
    ...(recordPageNoindex(detail.publishedVerdict, sides) ? { noindex: true } : {}),
  });
}

function fmt(d: Date | null): string {
  return d ? d.toISOString().slice(0, 16).replace("T", " ") + " UTC" : "-";
}

export default async function ObservatoryEndpointPage({ params, searchParams }: Props) {
  const { id } = await params;
  const dataRead = await readRecord(async () => {
    const data = await withReadBatching(async () => await getRecordPageDataCached(id));
    if (!data) notFound();
    return data;
  });
  if (isRecordsUnread(dataRead)) {
    return <PublicRecordsFailedPage title="Observatory record" />;
  }
  const data = dataRead;

  const { detail, sides, host: recordHost, hostL1AllTime, retestLabels } = data;
  const { endpoint, probes, events, publishedVerdict, l1, purchases } = detail;
  const disputePurchase = purchaseParam((await searchParams)?.purchase);
  // D-03: フォーム異議が L0 の優先の列に入る出品か（掲載中でパステンプレート以外）。入らない頁では「次の実行で」を言わない。
  const disputeReprobe = formDisputeReprobeOf({ status: endpoint.status, pathTemplate: isPathTemplate(endpoint.resourceUrl) });
  const showWithdrawn =
    publishedVerdict === "withdrawn" || purchases.some((p) => purchaseShownAsWithdrawn(endpoint.status, p.status));
  const shownSides = purchases.map((p) => sides?.rows.get(recordRowKey(p.attemptedAt, p.status, p.txHash)) ?? null);
  const endpointHost = (() => {
    try {
      return new URL(endpoint.resourceUrl).host;
    } catch {
      return endpoint.id.slice(0, 8);
    }
  })();
  const probeVerdicts = probes.map((p) => p.verdict);
  const l0MeasuredOn = probes[0]?.probedAt?.toISOString().slice(0, 10) ?? null;
  const badgeMeasuredOn =
    l1.attempts === 0 && endpointHasL0Probe(probeVerdicts)
      ? l0MeasuredOn
      : purchases.find((p) => p.attemptedAt)?.attemptedAt?.toISOString().slice(0, 10) ?? null;
  // バッジの文言は receipt-badge.ts / l0-offer-badge.ts から出す。ここで組み直すと SVG と散文がずれる。
  const badge =
    l1.attempts === 0 && endpointHasL0Probe(probeVerdicts)
      ? endpointL0OfferBadge({
          publishedWord: publishedVerdict,
          subject: endpointHost,
          measuredOn: badgeMeasuredOn,
        })
      : endpointReceiptBadge({
          attemptCount: l1.attempts,
          settledCount: l1.settled,
          deliveredCount: l1.delivered,
          inconclusiveCount: l1.inconclusive,
          inconclusiveSettledCount: l1.inconclusiveSettled,
          vet402Side: sides
            ? {
                count: sides.vet402Side,
                settled: sides.vet402SideSettled,
                held: sides.vet402SideHeld,
                heldSettled: sides.vet402SideHeldSettled,
              }
            : undefined,
          subject: endpointHost,
          measuredOn: badgeMeasuredOn,
        });
  const embedStaleClause = receiptBadgeEmbedStaleClause({
    subject: endpointHost,
    measuredOn: badgeMeasuredOn,
    endpointId: endpoint.id,
  });
  const hostCrosslinkSentence = recordHostCrosslinkSentence(hostL1AllTime);
  const showReceiptBadgeEmbed = l1.settled > 0 || (l1.attempts === 0 && endpointHasL0Probe(probeVerdicts));
  // 6 decimals の USDC と分かる資産のときだけ換算する。不明な資産は base units のまま。
  const declaredUsdc = declaredUsdcAmount(endpoint.priceAmount, endpoint.network, endpoint.priceAsset);
  const lastProbedAt = probes[0]?.probedAt ?? null;
  const lastProbed =
    lastProbedAt && detail.lastProbedAgeDays !== null
      ? `${lastProbedAt.toISOString().slice(0, 10)} · ${detail.lastProbedAgeDays === 0 ? "today" : detail.lastProbedAgeDays === 1 ? "1 day ago" : `${detail.lastProbedAgeDays} days ago`}`
      : "never";
  const usd = (units: string | null) => {
    if (!units || !/^\d+$/.test(units)) return null;
    const n = Number(units) / 1_000_000;
    return n >= 0.01 ? `$${n.toFixed(2)}` : `$${n.toFixed(4).replace(/0+$/, "")}`;
  };
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const fixDeadline = blockFixDeadline();
  const initialCheck = await withReadBatching(() =>
    readRecordPageCheck(endpoint.resourceUrl, {
      observatoryId: endpoint.id,
      method: endpoint.method ?? undefined,
      // 2026-12-22 費用の第2段 P2: 本体で読んだ出品の行と分類をカードの読みへ渡す（同じ読みを 2 本省く・値は同じ）。
      prefetch: data.cardPrefetch,
    }),
  );
  const blockFixes = await withReadBatching(() => readBlockFixes(initialCheck, endpoint.id, fixDeadline, probes[0]?.reasonDetail ?? null));
  const purchaseRecordedUnderSiblingId =
    purchases.length === 0
      ? siblingPurchaseListingIdFromCheck(initialCheck, endpoint.id, endpoint.network ?? null)
      : null;
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Observatory", path: "/observatory" },
    { name: endpoint.resourceKey, path: `/observatory/e/${id}` },
  ]);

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
            <span>Endpoint record: free probe and paid tests</span>
            {/* 2026-12-08 監査 N-2: この語は無料の到達確認（L0）の結果で、下のカードの判定ではない。
                "published state:" の語は surface-canary が読むので残す（大小は区別しない）。 */}
            <span className="inline-flex items-center gap-1.5">
              Free probe (no payment), published state:{" "}
              {publishedVerdict === "withdrawn" ? (
                <span className="text-brand-lift">withdrawn</span>
              ) : (
                <VerdictWord verdict={publishedVerdict} />
              )}
            </span>
            {/* 2026-09-02 UX 監査: 「毎日プローブ」と読まれないよう、この記録の鮮度を
                doc-head で明示する。日付は UTC、日数は表示時点との差。 */}
            <span className="doc-asof">Last probed: {lastProbed}</span>
            <span>
              {hostCrosslinkSentence ? <>{hostCrosslinkSentence}{" "}</> : null}
              <Link href={`/sellers/${encodeURIComponent(recordHost)}`} className="underline">
                Host purchase record for {recordHost}
              </Link>
            </span>
          </div>
          <div className="page-meta-col">
            <span>vet402</span>
            <span>
              <Link href="/observatory" className="underline">
                Back to the register
              </Link>
            </span>
            <span>
              <Link href="/observatory/methodology" className="underline">
                Methodology
              </Link>
            </span>
          </div>
        </div>

        {/* 2026-12-08 監査 r2 C: 見出しを検索の問いの形にする（resource_key は {host}{path}）。 */}
        <h1 className="page-title mt-8 break-words [overflow-wrap:anywhere]">{recordPageHeading(endpoint.resourceKey)}</h1>
        {/* 2026-12-08 UI 監査 P1-8: 判定（ALLOW/WARN/BLOCK・配達数 n/m・最終日）を h1 の直下に。ホームと同じカード。
            パステンプレートの出品は GET /api/v1/check が1つの URL に引けないので出さない。 */}
        {!isPathTemplate(endpoint.resourceUrl) ? (
          <div className="mt-6 w-full max-w-[34rem]" data-testid="record-verdict-card">
            <SellerVerdictCard
              key={endpoint.id}
              host={endpointHost}
              listingUrl={endpoint.resourceUrl}
              method={endpoint.method ?? null}
              endpointId={endpoint.id}
              initial={initialCheck}
            />
          </div>
        ) : null}
        <BlockFixSection fixes={blockFixes} />
        {showWithdrawn && <p className="doc-p">{withdrawnFromCatalogSentence()}</p>}
        {endpoint.isOperatorEndpoint && (
          <p className="mt-4 border border-brand-line bg-brand-wash px-4 py-3 text-[0.8125rem] text-brand-lift">
            This is vet402&rsquo;s own endpoint. It is shown here for
            transparency but is <strong>excluded from the network measurements</strong>: a
            measurer is not a neutral third party in its own numbers, and the L1 buyer never
            purchases from it.
          </p>
        )}
        <h2 className="sec-head">
          <span className="sec-no">1.</span>
          <span>Catalog declaration</span>
        </h2>
        <TableScroll label="Catalog declaration for this endpoint">
          <table className="fact-table">
            <caption className="sr-only">Catalog declaration for this endpoint</caption>
            <tbody>
              <tr>
                <td>Resource URL</td>
                <td className="break-all">{endpoint.resourceUrl}</td>
              </tr>
              <tr>
                <td>Source</td>
                <td>
                  {endpoint.source}
                  {endpoint.source === OPERATOR_SOURCE ? (
                    <>
                      {" "}
                      ({OPERATOR_SOURCE_NOTE}{" "}
                      <a className="doc-link" href={OPERATOR_LISTINGS_URL}>
                        {OPERATOR_LISTINGS_FILE}
                      </a>
                      )
                    </>
                  ) : null}
                </td>
              </tr>
              <tr>
                <td>Declared method</td>
                <td>{endpoint.method ?? "undeclared"}</td>
              </tr>
              <tr>
                <td>Catalog network</td>
                <td>{endpoint.network ?? "-"}</td>
              </tr>
              <tr>
                <td>Receiving address</td>
                <td className="break-all">{endpoint.payTo ?? "-"}</td>
              </tr>
              {declaredUsdc ? (
                <tr>
                  <td>Declared price</td>
                  <td>
                    {declaredUsdc} USDC <span className="text-brand-lift">({endpoint.priceAmount} base units)</span>
                  </td>
                </tr>
              ) : (
                <tr>
                  <td>Declared price (base units)</td>
                  <td>{endpoint.priceAmount ?? "-"}</td>
                </tr>
              )}
              <tr>
                <td>Catalog status</td>
                <td>
                  {endpoint.status}
                  {endpoint.delistedAt ? ` (since ${fmt(endpoint.delistedAt)})` : ""}
                </td>
              </tr>
              <tr>
                <td>First seen / last seen</td>
                <td>
                  {fmt(endpoint.firstSeenAt)} / {fmt(endpoint.lastSeenAt)}
                </td>
              </tr>
              <tr>
                <td>Calls / payers (30d), as the catalog reports them. others_30d in the check is vet402&apos;s own count on the chains it indexes, so the two differ.</td>
                <td>
                  {endpoint.qualityCalls30d?.toLocaleString() ?? "-"} /{" "}
                  {endpoint.qualityPayers30d?.toLocaleString() ?? "-"}
                </td>
              </tr>
            </tbody>
          </table>
        </TableScroll>

        <h2 className="sec-head">
          <span className="sec-no">2.</span>
          <span>Probe history</span>
        </h2>
        {probes.length === 0 ? (
          <>
            <p className="doc-p text-brand-lift">No probes recorded yet.</p>
            {initialCheck?.l0_sibling_reading_note ? (
              <p className="doc-p text-brand-lift">{initialCheck.l0_sibling_reading_note}</p>
            ) : null}
          </>
        ) : (
          <>
          {/* 2026-09-02 UI/UX 監査（続）: 表の前に時間軸を 1 本。いつ・何回・どの判定かが
              読む前に見える。「毎日測っていない」も隠れない。 */}
          <ProbeTimeline
            n={1}
            probes={probes
              .filter((p): p is typeof p & { probedAt: Date } => p.probedAt !== null)
              .map((p) => ({ at: p.probedAt, verdict: (p.verdict === "pass" || p.verdict === "fail" ? p.verdict : "unverified") as L0Verdict }))}
            caption={
              <>
                Probe timeline, last {probes.length} probe{probes.length === 1 ? "" : "s"} for this endpoint (UTC). Filled = pass,
                crossed = fail, dashed = unverified. Same-day probes overlap.
              </>
            }
          />
          <TableScroll label="L0 probe history, newest first">
            <table className="fact-table">
              <caption className="sr-only">L0 probe history, newest first</caption>
              <thead>
                <tr>
                  <th scope="col">Probed at</th>
                  <th scope="col">Method</th>
                  <th scope="col">Verdict</th>
                  <th scope="col" className="num">
                    HTTP
                  </th>
                  <th scope="col" className="num">
                    Latency
                  </th>
                  <th scope="col">Reason</th>
                </tr>
              </thead>
              <tbody>
                {probes.map((p, i) => (
                  <tr key={i}>
                    <td className="whitespace-nowrap">{fmt(p.probedAt)}</td>
                    <td>{p.method}</td>
                    <td>
                      {p.verdict === "pass" || p.verdict === "fail" || p.verdict === "unverified" ? (
                        <VerdictWord verdict={p.verdict} />
                      ) : (
                        p.verdict
                      )}
                    </td>
                    <td className="num">{p.httpStatus ?? "-"}</td>
                    <td className="num">{p.latencyMs === null ? "-" : `${p.latencyMs} ms`}</td>
                    <td>
                      {p.failReason ?? "-"}
                      {/* 2026-09-29 監査 5 周目: 何が不正だったか（記録済みの範囲）を 1 行で。定義は方法論の表。 */}
                      {p.reasonDetail && <span className="block text-xs text-brand-lift">{p.reasonDetail}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
          </>
        )}

        <h2 className="sec-head">
          <span className="sec-no">3.</span>
          <span>L1: real purchases</span>
        </h2>
        {purchases.length === 0 ? (
          purchaseRecordedUnderSiblingId ? (
            <p className="doc-p text-brand-lift">
              vet402 bought this URL on this network, and the purchase is recorded under another listing of the same URL.{" "}
              <Link href={`/observatory/e/${purchaseRecordedUnderSiblingId}`} prefetch={false} className="underline">
                See that purchase
              </Link>
              .
            </p>
          ) : (
            <p className="doc-p text-brand-lift">
              No paid purchases recorded for this endpoint yet.
            </p>
          )
        ) : (
          <>
            {/* 2026-09-04 外部監査 E・P0-3: この行は settled だけを出していた。
                settled は転送の確認、delivered は応答の到着で、別の事実である。
                api.exa.ai/search は settled 10 件のうち 2xx が 0 件だった。 */}
            <p className="doc-p">
              <strong>All chains</strong>, full history on this listing, not only the last {L1_WINDOW_DAYS} days and not
              one chain. The verdict card above counts paid calls in the last {L1_WINDOW_DAYS} days on all chains. The
              purchase table below is full history on all chains, one line per purchase. The settled and delivered
              sentence after this paragraph uses the same full history as the table.{" "}
              <a href="/api/v1/delivery/sellers.json" className="underline">
                sellers.json
              </a>{" "}
              is the last {L1_WINDOW_DAYS} days, one row per chain vet402 paid on.
            </p>
            <p className="doc-p">
              {/* 2026-09-29 第6巡: 「receipt」は売り手の受領証（PAYMENT-RESPONSE）の意味だけにする。settled の行には
                  売り手が受領証を返さず vet402 の索引で見つけた tx の行もあるので「settled on-chain」と書く。 */}
              {l1.settled} <Link href="/observatory/glossary#l1-settled">{metricNameById("l1-settled")}</Link> of{" "}
              {l1.attempts}{" "}
              <Link href="/observatory/glossary#l1-attempts">{metricNameById("l1-attempts")}</Link>, and{" "}
              {l1.delivered}{" "}
              <Link href="/observatory/glossary#l1-delivered">{metricNameById("l1-delivered")}</Link> of those also
              returned a deliverable <code>2xx</code> response (other than{" "}
              <code>202 Accepted</code> with a non-empty body), or a <code>202 Accepted</code> whose result vet402
              fetched and found complete with a result beyond status words. Each settled row
              carries its on-chain transaction hash, and that transaction is the evidence. On this page a{" "}
              <em>receipt</em> means the seller&apos;s own settlement receipt (<code>PAYMENT-RESPONSE</code>); a
              settled row can have none (see &ldquo;tx from vet402&apos;s index&rdquo;).{" "}A settled
              row reads as <strong>nonce-bound</strong> when the on-chain re-read matched the
              one-time value stored for that purchase, so the transaction is the one for this purchase.
              Stellar is not in this count. The Stellar re-read checks payer, payee, amount and asset. A row reads as{" "}
              <strong>amount + payee</strong> when the re-read matched payer, payee, amount and asset and did not
              bind a one-time value. That tier holds rows from before 2026-09-04 and Stellar rows. They keep the settled
              label rather than being demoted (
              <Link href="/observatory/methodology" className="underline">
                methodology
              </Link>
              ).{" "}
              <strong>settled</strong> is the transfer vet402 confirmed on-chain. <strong>delivered</strong>{" "}
              is a 2xx other than 202 with a non-empty body, or a 202 whose result vet402 fetched and found complete with a result beyond status words. A
              settled row whose paid request answered 5xx counts as
              settled and not as delivered.{" "}
              <Link href="/observatory/methodology" className="underline">
                definitions
              </Link>
              .
            </p>
            {purchases.some((p) => p.settlementSource === "circle_gateway") && (
              <p className="doc-p">
                A row marked <strong>Circle Gateway batch</strong> carries the batch transaction instead of a
                hash of its own, because one batch can settle many payments. It has no transfer of its own to the seller.
                Circle&apos;s Gateway API names the batch for the purchase&apos;s nonce, and vet402 checks the
                buyer&apos;s debit in that batch (
                <Link href="/observatory/methodology#gateway-batch" className="underline">
                  how to check it
                </Link>
                ).
              </p>
            )}
            {purchases.some((p) => p.settlementSource === "vet402_index") && (
              <p className="doc-p">
                A row marked <strong>tx from vet402&apos;s index</strong> came back with no settlement receipt
                from the seller. vet402&apos;s own index of on-chain settlements found the transfer afterwards
                (vet402&apos;s payer, this endpoint&apos;s payee, the exact amount, inside the time window)
                and the row goes through the same on-chain re-read as any other before it reads{" "}
                <code>settled</code>. The seller did not name that transaction. vet402 did (
                <Link href="/observatory/methodology" className="underline">
                  methodology
                </Link>
                ).
              </p>
            )}
            {l1.inconclusive > 0 && (
              <p className="doc-p">
                <strong>{l1.inconclusive} of those paid attempts are held as{" "}
                <code>inconclusive</code> rather than counted against this seller</strong>
                {" "}({l1.inconclusiveByReason.settled4xx} settled and answered 4xx,{" "}
                {l1.inconclusiveByReason.unsettled4xx} answered 4xx with no settlement receipt,{" "}
                {l1.inconclusiveByReason.payerUnfunded} answered 402 or 5xx while vet402&apos;s own payer wallet was
                out of USDC, 2026-09-13 00:00 to 2026-09-15 23:49 UTC). A 4xx says the request was
                not one the server would accept, and vet402 cannot rule out that the request was vet402&apos;s to
                get wrong. vet402 buys with no API key of the seller&apos;s, and sends a POST body only
                when the seller declares one. This is the same principle the methodology already
                applied to <code>path_template</code> URLs, applied to the body and the
                authentication header as well. The rows are not deleted and not hidden: they are
                below, with their status and HTTP code, and they are out of the denominator for{" "}
                <strong>delivered</strong> (
                <Link href="/corrections" className="underline">
                  corrections
                </Link>
                ).
              </p>
            )}
            {sides && sides.vet402Side > 0 && (
              <p className="doc-p">
                {sides.vet402Side} of the paid attempts failed on vet402&apos;s side (for example vet402&apos;s wallet was out of
                USDC, or vet402 did not send the input the listing declares). The rows stay in the table
                {l1.settled > 0 ? (
                  <>; the embeddable badge below leaves them out of its count and names them as &ldquo;vet402 side&rdquo;.</>
                ) : (
                  "."
                )}
              </p>
            )}
            {retestLabels.state === "unavailable" ? (
              <p className="doc-p text-brand-lift">{RETEST_LABELS_UNAVAILABLE_SENTENCE}</p>
            ) : null}
            <RecordTerms purchases={purchases} held={shownSides.map((x) => x?.held ?? null)} />
            <SettleGauge
              n={2}
              settled={l1.settled}
              attempts={l1.attempts}
              caption={<>Settle-through: one cell per paid attempt. Filled = settled on-chain, crossed = signed, and not settled on-chain.</>}
            />
            <TableScroll label="L1 purchase history, newest first">
              <table className="fact-table">
                <caption className="sr-only">L1 purchase history, newest first</caption>
                <thead>
                  <tr>
                    {/* 2026-09-04 監査 P2-18: 390px で HTTP が 2 段目の右端（→ 2 more columns の先）に
                        隠れ、settled でも配達失敗（HTTP 400）が見えなかった。先頭 3 列を
                        Attempted / Result / HTTP に、受領証は 4 列目へ。 */}
                    <th scope="col">Attempted at</th>
                    <th scope="col">Result</th>
                    <th scope="col" className="num">
                      HTTP
                    </th>
                    <th scope="col">On-chain tx</th>
                    {/* 5 列目。先頭 4 列は動かさない（parseRecordPage は 4 列目を tx として読む）。 */}
                    <th scope="col">Payment chain</th>
                    <th scope="col" className="num">
                      Latency
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {/* 2026-09-02 UX 監査: 7 列だと 1280px でも受領証列が初期表示の外に出ていた
                      （表 731px・紙面 665px）。この製品の主張は「受領証がある」なので、
                      受領証を 3 列目に置き、金額・HTTP・L2 は同じ行の 2 段目に落とす。
                      2026-09-04 P2-18: HTTP を 3 列目へ戻し（配達失敗が見えるように）、受領証は 4 列目。 */}
                  {purchases.map((p, i) => {
                    const paidOn = receiptNetwork(p.network, endpoint.network);
                    // Circle Gateway の行は共有のバッチ tx を出す（txHash には置かない。settlement-source.ts）。
                    const shownTx = p.txHash ?? p.gatewayBatchTx;
                    const shownWithdrawn = purchaseShownAsWithdrawn(endpoint.status, p.status);
                    return (
                    <Fragment key={i}>
                      {/* 2 段目に続くので 1 段目の罫線は消す。globals.css は触らない——Turbopack の
                          ビルドキャッシュがグローバル CSS の変更だけを落とす事故（2026-08-12・
                          2026-09-02 再発）を避け、ユーティリティで当てる。 */}
                      <tr>
                        {/* 375px では "2026-09-01 12:07 UTC"（20 文字）が受領証列を画面外に押し出す。
                            モバイルは月日と時刻だけ（年と UTC は 1 段目の見出しと doc-head が持つ）。 */}
                        <td className="whitespace-nowrap border-b-0 pb-0.5">
                          <span className="sm:hidden">{fmt(p.attemptedAt).slice(5, 16)}</span>
                          <span className="hidden sm:inline">{fmt(p.attemptedAt)}</span>
                        </td>
                        {/* 2026-09-05 監査 S-4 / S-17: settled の証拠強度は 1 段ではない。
                            nonce 束縛が入ったのは 2026-09-04 12:00 UTC で、それ以前の行は
                            金額・宛先・資産の一致まで。行ごとに強度を出す。 */}
                        <td className="border-b-0 pb-0.5">
                          {/* 2026-10-24 review: keep the purchase's own status. The route being withdrawn from the catalog
                              is added after it, so the row still says what happened to the payment. */}
                          {shownWithdrawn
                            ? `${p.status} (${WITHDRAWN_FROM_CATALOG})`
                            : p.settledTier === "nonce_bound"
                              ? "settled (nonce-bound)"
                              : p.settledTier === "amount_payee_only"
                                ? "settled (amount + payee)"
                                : p.status}
                          {/* 2026-09-20: その tx を名指したのが売り手でなく vet402 の決済索引なら、行でそう言う
                              （settlement-source.ts）。売り手がレシートを返した行と同じ顔で出さない。 */}
                          {p.settlementSource === "vet402_index" && (
                            <span className="block text-xs font-normal text-brand-lift">tx from vet402&apos;s index</span>
                          )}
                          {p.settlementSource === "circle_gateway" && (
                            <span className="block text-xs font-normal text-brand-lift">Circle Gateway batch</span>
                          )}
                        </td>
                        <td
                          className={`num border-b-0 pb-0.5 ${!shownWithdrawn && typeof p.httpStatusPaid === "number" && p.httpStatusPaid >= 400 ? "text-block-ink font-semibold" : ""}`}
                        >
                          {p.httpStatusPaid ?? "-"}
                        </td>
                        <td className="whitespace-nowrap border-b-0 pb-0.5">
                          {/* 2026-09-02 監査: basescan 固定で Solana の受領証が壊れたリンクだった。
                              行き先はチェーンで決め（chains.ts explorerTxUrl）、形が合わなければ
                              リンクにしない。 */}
                          {shownTx ? (
                            (() => {
                              const url = explorerTxUrl(paidOn, shownTx);
                              const short = `${shownTx.slice(0, 10)}…${shownTx.slice(-4)}`;
                              return url ? (
                                <a href={url} className="underline" rel="noopener noreferrer">
                                  {short}
                                </a>
                              ) : (
                                <span title={shownTx}>{short}</span>
                              );
                            })()
                          ) : (
                            "-"
                          )}
                        </td>
                        <td className="whitespace-nowrap border-b-0 pb-0.5">{paidOn ? paymentChainLabel(paidOn) : "-"}</td>
                        <td className="num border-b-0 pb-0.5">{p.latencyMs === null ? "-" : `${p.latencyMs} ms`}</td>
                      </tr>
                      <tr className="fact-subrow">
                        <td colSpan={6} className="pt-0 font-[family-name:var(--font-mono)] text-xs font-normal text-brand-lift">
                          {p.amountUnits
                            ? `${p.amountUnits} units${paidAmountNote(paidOn, p.asset ?? null, p.amountUnits, usd(p.amountUnits))}`
                            : "amount -"}
                          {/* 2026-09-29 監査 7 周目: 判定・export.csv の l2_reading と同じ読み直しの値。記録した値が違えば添える。 */}
                          {" · "}L2 {p.l2ReadingLabel ?? p.l2Reading ?? p.l2Schema ?? "—"}
                          {p.l2Reading && p.l2Schema && p.l2Reading !== p.l2Schema ? ` (recorded ${p.l2Schema})` : ""}
                          {/* 2026-09-29 第4巡: 売り手頁と同じ語で「どちらの側か」。 */}
                          {shownSides[i] && (
                            <span className="block font-[family-name:var(--font-sans)] text-[0.8125rem] text-brand-ink">
                              Whose side: <WhoseSide r={shownSides[i]!} />
                            </span>
                          )}
                          {shownWithdrawn && (
                            <span className="block font-[family-name:var(--font-sans)] text-[0.8125rem] text-brand-ink">
                              {withdrawnL0FailNote()}
                            </span>
                          )}
                          <span className="block font-[family-name:var(--font-sans)] text-[0.8125rem] text-brand-ink">
                            Stage: {p.stage}
                            {p.revokedAt ? ` · revoked at ${p.revokedAt.slice(0, 16).replace("T", " ")} UTC` : ""}
                          </span>
                          {(() => {
                            const origin =
                              retestLabels.state === "ok"
                                ? retestLabels.labels.get(recordRowKey(p.attemptedAt, p.status, p.txHash))
                                : undefined;
                            return origin ? (
                              <span className="block font-[family-name:var(--font-sans)] text-[0.8125rem] text-brand-ink">
                                {sellerRetestLabelSentence(origin)}
                              </span>
                            ) : null;
                          })()}
                        </td>
                      </tr>
                    </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </TableScroll>
            {showReceiptBadgeEmbed && (
              <div className="mt-6">
                <p className="doc-caption">Add this badge to your docs</p>
                <p className="doc-p mt-2 text-brand-lift">
                  {l1.settled > 0 ? (
                    <>
                      Run this endpoint? Show the settle-through record vet402 measured: the badge reads{" "}
                      <span className="whitespace-nowrap">{badge.label}</span> and updates as the record grows.
                    </>
                  ) : (
                    <>
                      Show the free L0 probe result for this listing: the badge reads{" "}
                      <span className="whitespace-nowrap">{badge.label}</span>. It is not a paid receipt.
                    </>
                  )}{" "}
                  {embedStaleClause}It states a measurement, not a rating.
                </p>
                <p className="mt-3">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={`/api/badge/endpoint/${id}.svg`}
                    alt={badge.aria}
                    width={receiptBadgeWidth(badge.label, badge.sublabel)}
                    height={RECEIPT_BADGE_HEIGHT}
                  />
                </p>
                <CodeBlock
                  label="Receipt badge embed (Markdown)"
                  code={`[![vet402 receipt](${SITE_URL}/api/badge/endpoint/${id}.svg)](${SITE_URL}/observatory/e/${id})`}
                />
              </div>
            )}
          </>
        )}

        {/* 段 2「名前を取る」（2026-09-02 敵対的監査 F7）: 価値を受け取った直後＝L1 表
            （無ければ §3 本文）の直下。対価は「この記録の判定が変わったら 1 通」。 */}
        {/* /sellers/[host] の各出品の "Email me when this result changes" がここへ飛ぶ（2026-09-29）。
            id は SellersViews の RECORD_NOTIFY_ANCHOR と同じ値。 */}
        <div id="notify" className="scroll-mt-24">
          <RecordSubscribe endpointId={id} kind="notify" />
        </div>

        <h2 className="sec-head">
          <span className="sec-no">4.</span>
          <span>Catalog listing events</span>
        </h2>
        {events.length === 0 ? (
          <p className="doc-p text-brand-lift">No listing changes observed.</p>
        ) : (
          <TableScroll label="Catalog listing events, newest first">
            <table className="fact-table">
              <caption className="sr-only">Catalog listing events, newest first</caption>
              <thead>
                <tr>
                  <th scope="col">Detected on</th>
                  <th scope="col">Event</th>
                  <th scope="col">Before</th>
                  <th scope="col">After</th>
                </tr>
              </thead>
              <tbody>
                {events.map((e, i) => (
                  <tr key={i}>
                    <td className="whitespace-nowrap">{e.detectedOn}</td>
                    <td>{e.eventType}</td>
                    <td>
                      <code>{JSON.stringify(e.prevValue)}</code>
                    </td>
                    <td>
                      <code>{JSON.stringify(e.newValue)}</code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}

        <p className="doc-p">
          <em>unverified is not a failure</em>; a <code>fail</code> is published only after two
          consecutive failing probes. Definitions:{" "}
          <Link href="/observatory/methodology" className="underline">
            methodology
          </Link>
          .
        </p>

        {/* 2026-09-02 敵対的監査 F6: 記録頁に異議の入口がなかった（署名付きの API 経路のみ）。 */}
        {/* 2026-09-29 第4巡: 売り手頁の各行の「Dispute this purchase」がここへ飛ぶ（?purchase= で購入の時刻を渡す）。
            id は SellersViews の RECORD_DISPUTE_ANCHOR と同じ値。 */}
        <h2 className="sec-head scroll-mt-24" id={RECORD_DISPUTE_ANCHOR}>
          <span className="sec-no">5.</span>
          <span>Dispute this record</span>
        </h2>
        {/* 2026-10-21 A-16: 異議で買い直すと読ませない。見出しの直下に、売り手頁の After a fix と同じ文。 */}
        <p className="doc-p">
          <strong>{DISPUTE_NO_PURCHASE}</strong>
        </p>
        <p className="doc-p">
          Think a measurement above is wrong? Say which probe or purchase and what you observed
          instead. One person reads it and replies. The record is never deleted on dispute: if it
          was wrong, the correction is published with the same weight. If it was right, it stands.{" "}
          {recordPageDisputeText(l0ProbeScheduleLabel(), disputeReprobe)}{" "}
          Send the dispute to{" "}
          <a className="underline" href={SUPPORT_MAILTO}>
            {SUPPORT_EMAIL}
          </a>
          . Published corrections are listed at{" "}
          <Link href="/corrections" className="underline">
            /corrections
          </Link>
          . Operators who control the receiving address can also sign a dispute via{" "}
          <code>POST /api/v1/observatory/disputes</code> (
          <Link href="/docs/api" className="underline">
            API reference
          </Link>
          ). That route runs one fresh L0 check under the normal publication gate. A later purchase
          comes from the regular schedule.
        </p>
        {disputePurchase && (
          <p className="doc-p">
            About the purchase at <code>{disputePurchase}</code> (UTC). The form starts with that time; add what you
            saw instead.
          </p>
        )}
        <RecordSubscribe
          endpointId={id}
          kind="dispute"
          disputeReprobe={disputeReprobe}
          initialReason={disputePurchase ? `Purchase at ${disputePurchase} (UTC). What I saw instead: ` : undefined}
        />
      </article>
    </main>
  );
}

/**
 * 表の用語の説明（2026-09-29 第4巡: settle_failed・unsettled_4xx・L2 not_checked・nonce-bound などを、その場で 1 文で）。
 * 表に出ている語だけを並べる。
 */
function RecordTerms({
  purchases,
  held,
}: {
  purchases: readonly {
    status: string;
    settledTier?: string | null;
    stage?: string | null;
    l2Schema: string | null;
    l2Reading?: string | null;
    l2ReadingLabel?: string | null;
  }[];
  held: readonly (string | null)[];
}) {
  const items: { term: string; gloss: string }[] = [];
  const seen = new Set<string>();
  const add = (term: string, gloss: string | undefined) => {
    if (!gloss || seen.has(term)) return;
    seen.add(term);
    items.push({ term, gloss });
  };
  for (const p of purchases) {
    if (p.settledTier === "nonce_bound") add("settled (nonce-bound)", `${STATUS_GLOSS.settled}, and ${TIER_GLOSS.nonce}`);
    else if (p.settledTier === "amount_payee_only") add("settled (amount + payee)", `${STATUS_GLOSS.settled}: ${TIER_GLOSS.amountPayee}`);
    else add(p.status, STATUS_GLOSS[p.status]);
  }
  for (const h of held) if (h) add(h, (HELD_GLOSS as Readonly<Record<string, string>>)[h] ? `held_reason in the export: ${(HELD_GLOSS as Readonly<Record<string, string>>)[h]}` : undefined);
  for (const p of purchases) {
    const l2 = p.l2ReadingLabel ?? p.l2Reading ?? p.l2Schema;
    if (l2) add(`L2 ${l2}`, L2_GLOSS[l2]);
  }
  for (const p of purchases) {
    if (!p.stage) continue;
    const def = STAGE_DEFINITIONS[p.stage as PurchaseStageKey];
    if (!def) continue;
    const gloss = def.endsWith(".") ? def.slice(0, -1) : def;
    add(`Stage ${p.stage}`, gloss);
  }
  if (items.length === 0) return null;
  return (
    <div className="mt-4 text-[0.8125rem]">
      <p className="doc-caption">Terms in this table</p>
      <dl className="mt-1 grid grid-cols-1 gap-y-0.5 sm:grid-cols-[minmax(10rem,auto)_1fr] sm:gap-x-4">
        {items.map((x) => (
          <Fragment key={x.term}>
            <dt>
              <code>{x.term}</code>
            </dt>
            <dd className="m-0 mb-1 text-brand-lift sm:mb-0">{x.gloss}.</dd>
          </Fragment>
        ))}
        <dt>
          <code>Whose side</code>
        </dt>
        <dd className="m-0 text-brand-lift">
          the same words as the seller page: seller&apos;s side only after failures on two different days (UTC),
          marked &ldquo;{UNDER_RECHECK}&rdquo;; vet402&apos;s side; or not sorted (
          <Link href="/observatory/methodology#whose-side" className="underline">
            the rules
          </Link>
          ).
        </dd>
      </dl>
    </div>
  );
}
