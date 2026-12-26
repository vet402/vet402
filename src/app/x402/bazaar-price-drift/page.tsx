import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { breadcrumbJsonLd, citeAs, DATA_LICENSE_URL, datasetJsonLd, pageMetadata, webPageJsonLd } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { SITE_URL } from "@/lib/site-url";
import { TableScroll } from "@/components/site/TableScroll";
import { getBazaarPriceDriftCached } from "@/lib/observatory/cached-reads";
import { isRecordsUnread, readRecord } from "@/lib/public/records-read";
import { PublicRecordsFailedPage } from "@/components/site/PublicRecordsFailedPage";
import {
  DRIFT_CLASS_LABEL,
  DRIFT_WEEKS,
  driftHeadlineSentence,
  MEASURED_CLASSES,
  TOP_PAYTO_LIMIT,
} from "@/lib/observatory/bazaar-price-drift";
import {
  DRIFT_JSON_PATH,
  DRIFT_MEASUREMENT_TECHNIQUE,
  DRIFT_PAGE_DESCRIPTION,
  DRIFT_PAGE_TITLE,
  DRIFT_PATH,
} from "@/lib/observatory/bazaar-price-drift-copy";

/**
 * /x402/bazaar-price-drift（2026-12-06）: CDP Bazaar の掲載価格と実際の 402 の価格のずれ。
 * 数字は描画のたびに DB（キャッシュは他の公開頁と同じ unstable_cache・PUBLIC_READ_REVALIDATE）から読む。
 * 比べ方と限界は src/lib/observatory/bazaar-price-drift.ts の冒頭。
 */

export const metadata: Metadata = pageMetadata({
  title: DRIFT_PAGE_TITLE,
  description: DRIFT_PAGE_DESCRIPTION,
  path: DRIFT_PATH,
  perRouteOgImage: true,
});

export const revalidate = 300;

function fmt(n: number): string {
  return n.toLocaleString("en-US");
}

function pct(n: number, d: number): string {
  if (d === 0) return "0%";
  return `${((n / d) * 100).toFixed(1)}%`;
}

function shortPayTo(a: string): string {
  return a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;
}

export default async function BazaarPriceDriftPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const driftRead = await readRecord(() => getBazaarPriceDriftCached());
  if (isRecordsUnread(driftRead)) {
    return <PublicRecordsFailedPage title={DRIFT_PAGE_TITLE} />;
  }
  const drift = driftRead;
  const live = true;
  const readAt = drift?.readAt ?? null;
  const c = drift?.current ?? null;

  const dataset =
    drift && readAt && c
      ? datasetJsonLd({
          name: "CDP Bazaar listed price vs live x402 price",
          citeName: "Bazaar price drift",
          description: DRIFT_PAGE_DESCRIPTION,
          path: DRIFT_PATH,
          citeUrl: `${SITE_URL}${DRIFT_JSON_PATH}`,
          retrievedAt: readAt,
          measurementTechnique: DRIFT_MEASUREMENT_TECHNIQUE,
          variableMeasured: [
            { name: "active CDP Bazaar listings with a price", value: drift.listed },
            { name: "listings whose live 402 was read", value: c.measured },
            { name: "same price as the listing", value: c.matches },
            { name: "live 402 asks more than the listing", value: c.higher },
            { name: "live 402 asks less than the listing", value: c.lower },
            { name: "live 402 names another asset or network", value: c.asset_or_network },
            { name: "no 402", value: c.no_402 },
          ],
          keywords: ["x402", "CDP Bazaar", "x402 price", "HTTP 402", "price mismatch", "listing accuracy"],
          dateModified: readAt,
          distribution: [
            {
              name: "Bazaar price drift JSON",
              encodingFormat: "application/json",
              contentUrl: `${SITE_URL}${DRIFT_JSON_PATH}`,
            },
          ],
        })
      : null;

  const webPage = webPageJsonLd({
    name: DRIFT_PAGE_TITLE,
    description: DRIFT_PAGE_DESCRIPTION,
    path: DRIFT_PATH,
    isBasedOn: `${SITE_URL}${DRIFT_JSON_PATH}`,
  });
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "x402", path: "/x402" },
    { name: "Statistics", path: "/x402/statistics" },
    { name: "Bazaar price drift", path: DRIFT_PATH },
  ]);

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet">
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(webPage) }} />
        {dataset ? (
          <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(dataset) }} />
        ) : null}
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }} />

        <div className="page-meta">
          <div className="page-meta-col">
            <span>L0 checks</span>
            {readAt ? (
              <span>
                Read <time dateTime={readAt}>{readAt}</time>
              </span>
            ) : (
              <span>Not read</span>
            )}
          </div>
          <div className="page-meta-col">
            <span>vet402</span>
            <span>
              <Link href="/x402/statistics" className="underline">
                x402 statistics
              </Link>
            </span>
          </div>
        </div>

        <h1 className="page-title mt-8">CDP Bazaar listed price vs live x402 price</h1>
        {drift && readAt ? (
          <p className="doc-p text-brand-deep font-medium">{driftHeadlineSentence(drift, readAt)}</p>
        ) : (
          <p className="doc-p">The checks could not be read for this rendering, so no counts are shown.</p>
        )}
        <p className="doc-p">
          The CDP Bazaar lists each x402 resource with a price. An agent that picks a seller from the Bazaar pays what the
          seller&apos;s live HTTP 402 asks, not what the listing says. vet402 sends an unpaid request to each listing on a
          schedule and keeps the 402 it gets back. This page compares the two prices for each active Bazaar listing that
          has one.
        </p>

        <h2 className="sec-head">
          <span className="sec-no">1.</span>
          <span>Listed price vs live 402, latest check per listing</span>
        </h2>
        {!live || !c || !drift ? (
          <p className="doc-p">The checks could not be read for this rendering, so no counts are shown.</p>
        ) : (
          <>
            <TableScroll label="Bazaar listed price vs live 402">
              <table className="fact-table">
                <caption className="sr-only">Active CDP Bazaar listings by how the live 402 price compares with the listing</caption>
                <thead>
                  <tr>
                    <th scope="col">Live 402 compared with the listing</th>
                    <th scope="col" className="num">
                      Listings
                    </th>
                    <th scope="col" className="num">
                      Share of read
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {MEASURED_CLASSES.map((k) => (
                    <tr key={k}>
                      <td className="text-brand">{DRIFT_CLASS_LABEL[k]}</td>
                      <td className="num">{fmt(c[k])}</td>
                      <td className="num">{pct(c[k], c.measured)}</td>
                    </tr>
                  ))}
                  <tr>
                    <td className="text-brand font-medium">Listings whose live 402 was read</td>
                    <td className="num font-medium">{fmt(c.measured)}</td>
                    <td className="num">100%</td>
                  </tr>
                </tbody>
              </table>
            </TableScroll>
            <p className="doc-p mt-4 text-[0.9375rem] text-brand-lift">
              Active Bazaar listings with a price: {fmt(drift.listed)}. Not checked yet: {fmt(drift.notProbed)}. Not read
              on the latest check (timeout, DNS, TLS or HTTP 429): {fmt(c.not_read)}. Those two groups are not in the table.
              {drift.latestProbeAt ? (
                <>
                  {" "}
                  The newest check in this read ran at <time dateTime={drift.latestProbeAt}>{drift.latestProbeAt}</time>.
                </>
              ) : null}
            </p>
          </>
        )}

        <h2 className="sec-head">
          <span className="sec-no">2.</span>
          <span>Receiving addresses with the most price differences</span>
        </h2>
        <p className="doc-p">
          Grouped by the payTo address in the listing. The host is the one with the most listings for that payTo. Up to{" "}
          {TOP_PAYTO_LIMIT} rows, counts only.
        </p>
        {!drift || drift.topPayTos.length === 0 ? (
          <p className="doc-p">No payTo with a price difference in this read.</p>
        ) : (
          <TableScroll label="payTo addresses with price differences">
            <table className="fact-table">
              <caption className="sr-only">payTo addresses whose listings most often differ from the live 402</caption>
              <thead>
                <tr>
                  <th scope="col">Host</th>
                  <th scope="col">payTo</th>
                  <th scope="col" className="num">
                    read
                  </th>
                  <th scope="col" className="num">
                    asks more
                  </th>
                  <th scope="col" className="num">
                    asks less
                  </th>
                  <th scope="col" className="num">
                    other asset or network
                  </th>
                </tr>
              </thead>
              <tbody>
                {drift.topPayTos.map((r) => (
                  <tr key={r.payTo}>
                    <td className="text-brand">
                      <span className="block max-w-[12rem] truncate sm:max-w-none" title={r.host ?? undefined}>
                        {r.host ?? "unknown"}
                      </span>
                    </td>
                    <td>
                      <code title={r.payTo}>{shortPayTo(r.payTo)}</code>
                    </td>
                    <td className="num">{fmt(r.measured)}</td>
                    <td className="num">{fmt(r.higher)}</td>
                    <td className="num">{fmt(r.lower)}</td>
                    <td className="num">{fmt(r.assetOrNetwork)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}

        <h2 className="sec-head">
          <span className="sec-no">3.</span>
          <span>By week</span>
        </h2>
        <p className="doc-p">
          For each of the last {DRIFT_WEEKS} weeks (UTC, starting Monday), each listing that is active today counts once, by
          its last check in that week. The current week is still open.
        </p>
        {!drift || drift.weekly.length === 0 ? (
          <p className="doc-p">No weekly rows in this read.</p>
        ) : (
          <TableScroll label="Bazaar price drift by week">
            <table className="fact-table">
              <caption className="sr-only">Bazaar listed price vs live 402 by week</caption>
              <thead>
                <tr>
                  <th scope="col">Week of</th>
                  <th scope="col" className="num">
                    read
                  </th>
                  <th scope="col" className="num">
                    same
                  </th>
                  <th scope="col" className="num">
                    asks more
                  </th>
                  <th scope="col" className="num">
                    asks less
                  </th>
                  <th scope="col" className="num">
                    other asset or network
                  </th>
                  <th scope="col" className="num">
                    no 402
                  </th>
                </tr>
              </thead>
              <tbody>
                {drift.weekly.map((w) => (
                  <tr key={w.weekStart}>
                    <td className="text-brand">
                      <time dateTime={w.weekStart}>{w.weekStart}</time>
                    </td>
                    <td className="num">{fmt(w.measured)}</td>
                    <td className="num">{fmt(w.matches)}</td>
                    <td className="num">{fmt(w.higher)}</td>
                    <td className="num">{fmt(w.lower)}</td>
                    <td className="num">{fmt(w.asset_or_network)}</td>
                    <td className="num">{fmt(w.no_402)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}

        <h2 className="sec-head">
          <span className="sec-no">4.</span>
          <span>How vet402 counts</span>
        </h2>
        <p className="doc-p">{DRIFT_MEASUREMENT_TECHNIQUE}</p>
        <p className="doc-p">
          vet402 compares the payment options that use the listed asset and network. If one of them asks the listed amount, the
          listing counts as the same price. If none does, the cheapest one decides between asks more and asks less. If no
          option uses the listed asset and network, the listing counts as another asset or network. A difference in the
          receiving address alone is not counted here.
        </p>
        <p className="doc-p">
          vet402 stores the listed and offered amounts when a check finds a difference. When a check finds the listed price,
          it stores no amounts, so that listing counts as the same price. On Hedera, a check that finds an HBAR amount at or below the listed one also stores no amounts and counts as the same price, because those sellers recompute the HBAR amount from a USD price. Checks made before 2026-09-29 did not store
          amounts, and a difference found by one of them is counted on its own row.
        </p>

        <p className="doc-p mt-8">
          Source:{" "}
          <a href={DRIFT_JSON_PATH} className="doc-link">
            {DRIFT_JSON_PATH}
          </a>{" "}
          ({DATA_LICENSE_URL}). Methodology:{" "}
          <Link href="/observatory/methodology" className="doc-link">
            observatory methodology
          </Link>
          . Paid purchase counts:{" "}
          <Link href="/x402/statistics" className="doc-link">
            x402 purchase statistics
          </Link>
          . Check one seller:{" "}
          <Link href="/x402/check-a-seller" className="doc-link">
            how to check an x402 seller before paying
          </Link>
          .{" "}
          {readAt
            ? citeAs("Bazaar price drift", `${SITE_URL}${DRIFT_JSON_PATH}`, readAt)
            : citeAs("Bazaar price drift", `${SITE_URL}${DRIFT_JSON_PATH}`)}
        </p>
      </article>
    </main>
  );
}
