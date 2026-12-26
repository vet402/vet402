import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { breadcrumbJsonLd, citeAs, DATA_LICENSE_URL, datasetJsonLd, pageMetadata, webPageJsonLd } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { SITE_URL } from "@/lib/site-url";
import { TableScroll } from "@/components/site/TableScroll";
import {
  DISPUTES_JSON_PATH,
  DISPUTES_MEASUREMENT_TECHNIQUE,
  DISPUTES_PAGE_DESCRIPTION,
  DISPUTES_PAGE_TITLE,
  DISPUTES_PATH,
  SELLER_DISPUTES,
} from "@/lib/observatory/seller-disputes";
import { disputePaths, disputeReceiptSentence, disputeSinceSentence, getSellerDisputesCached } from "@/lib/observatory/seller-disputes-public";
import { isRecordsUnread, readRecord } from "@/lib/public/records-read";
import { PublicRecordsFailedPage } from "@/components/site/PublicRecordsFailedPage";

/**
 * /x402/seller-disputes（2026-12-06）: 売り手からの申し立て・vet402 の判定・判定の後に測定で何が変わったか。
 * 申し立ての一覧は src/lib/observatory/seller-disputes.ts（リポで公開の正典）。数は描画のたびに DB
 * （キャッシュは他の公開頁と同じ unstable_cache・PUBLIC_READ_REVALIDATE）から読む。
 * 売り手のメールの文面・異議の中身・メールアドレス・人名は出さない。
 */

export const metadata: Metadata = pageMetadata({
  title: DISPUTES_PAGE_TITLE,
  description: DISPUTES_PAGE_DESCRIPTION,
  path: DISPUTES_PATH,
  perRouteOgImage: true,
});

export const revalidate = 300;

function fmt(n: number): string {
  return n.toLocaleString("en-US");
}

export default async function SellerDisputesPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const read = await readRecord(() => getSellerDisputesCached());
  if (isRecordsUnread(read)) {
    return <PublicRecordsFailedPage title={DISPUTES_PAGE_TITLE} />;
  }
  const readAt = read?.readAt ?? null;
  const disputes = read?.disputes ?? SELLER_DISPUTES.map((d) => ({ ...d, now: null }));
  const sumNow = (k: "listings" | "failing" | "passing" | "reprobed") =>
    disputes.reduce((s, d) => s + (d.now ? d.now[k] : 0), 0);

  const dataset =
    read && readAt
      ? datasetJsonLd({
          name: DISPUTES_PAGE_TITLE,
          citeName: "x402 seller disputes",
          description: DISPUTES_PAGE_DESCRIPTION,
          path: DISPUTES_PATH,
          citeUrl: `${SITE_URL}${DISPUTES_JSON_PATH}`,
          retrievedAt: readAt,
          measurementTechnique: DISPUTES_MEASUREMENT_TECHNIQUE,
          variableMeasured: [
            { name: "disputes decided", value: disputes.length },
            { name: "active listings on the disputed hosts", value: sumNow("listings") },
            { name: "listings failing on the disputed reason code", value: sumNow("failing") },
            { name: "listings passing", value: sumNow("passing") },
            { name: "listings checked again after the decision", value: sumNow("reprobed") },
          ],
          keywords: ["x402", "x402 seller", "dispute", "price mismatch", "measurement correction", "vet402 methodology"],
          dateModified: readAt,
          distribution: [
            {
              name: "x402 seller disputes JSON",
              encodingFormat: "application/json",
              contentUrl: `${SITE_URL}${DISPUTES_JSON_PATH}`,
            },
          ],
        })
      : null;

  const webPage = webPageJsonLd({
    name: DISPUTES_PAGE_TITLE,
    description: DISPUTES_PAGE_DESCRIPTION,
    path: DISPUTES_PATH,
    isBasedOn: `${SITE_URL}${DISPUTES_JSON_PATH}`,
  });
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "x402", path: "/x402" },
    { name: "Statistics", path: "/x402/statistics" },
    { name: "Seller disputes", path: DISPUTES_PATH },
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

        <h1 className="page-title mt-8">{DISPUTES_PAGE_TITLE}</h1>
        <p className="doc-p">
          An x402 seller can tell vet402 that a measurement of its listings is wrong. vet402 reads the dispute, decides, and
          lists the decision here with the date, the hosts and the reason code. After the decision takes effect, the next
          scheduled checks of those listings show whether anything changed, and this page counts them. The text of the
          seller&apos;s message is not published.
        </p>

        <h2 className="sec-head">
          <span className="sec-no">1.</span>
          <span>Disputes and what the checks found after the decision</span>
        </h2>
        <TableScroll label="x402 seller disputes">
          <table className="fact-table">
            <caption className="sr-only">Seller disputes, vet402 decisions and the latest checks of the disputed listings</caption>
            <thead>
              <tr>
                <th scope="col">Received</th>
                <th scope="col">Hosts</th>
                <th scope="col">Reason</th>
                <th scope="col" className="num">
                  Listings at receipt
                </th>
                <th scope="col" className="num">
                  Failing at receipt
                </th>
                <th scope="col" className="num">
                  Checked again
                </th>
                <th scope="col" className="num">
                  Pass now
                </th>
                <th scope="col" className="num">
                  Fail on reason now
                </th>
              </tr>
            </thead>
            <tbody>
              {disputes.map((d) => (
                <tr key={d.id}>
                  <td className="text-brand">
                    <time dateTime={d.receivedOn}>{d.receivedOn}</time>
                  </td>
                  <td>
                    <code className="whitespace-nowrap">{d.hostSuffix}</code>
                    {disputePaths(d).map((p) => (
                      <code key={p} className="block [overflow-wrap:anywhere]">
                        {p}
                      </code>
                    ))}
                  </td>
                  <td>
                    <code>{d.failReason}</code>
                  </td>
                  <td className="num">{fmt(d.atReceipt.listings)}</td>
                  <td className="num">{fmt(d.atReceipt.failing)}</td>
                  <td className="num">{d.now ? fmt(d.now.reprobed) : "not read"}</td>
                  <td className="num">{d.now ? fmt(d.now.passing) : "not read"}</td>
                  <td className="num">{d.now ? fmt(d.now.failing) : "not read"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
        <p className="doc-p mt-4 text-[0.9375rem] text-brand-lift">
          Hosts means the host shown and its subdomains. When a path is shown under the host, the counts are for that listing. Checked again counts the listings whose latest check ran after the decision took effect. Pass now and Fail on reason
          now count the active listings on those hosts today, by their latest check.
        </p>

        <h2 className="sec-head">
          <span className="sec-no">2.</span>
          <span>Decisions</span>
        </h2>
        <ul className="mt-3 space-y-6">
          {disputes.map((d) => (
            <li key={d.id} id={d.id}>
              <p className="doc-p">
                <strong>
                  <code className="[overflow-wrap:anywhere]">{d.hostSuffix}</code>
                </strong>{" "}
                {disputePaths(d).map((p) => (
                  <code key={p} className="[overflow-wrap:anywhere]">
                    {p}{" "}
                  </code>
                ))}
                (payTo <code className="[overflow-wrap:anywhere]">{d.payTo}</code>). {disputeReceiptSentence(d)}
              </p>
              <p className="doc-p">
                vet402&apos;s decision, sent on <time dateTime={d.repliedOn}>{d.repliedOn}</time>: {d.decision}{" "}
                <Link href={d.decisionHref} className="doc-link">
                  Methodology
                </Link>
                .
              </p>
              <p className="doc-p">{disputeSinceSentence(d, readAt)}</p>
            </li>
          ))}
        </ul>

        <h2 className="sec-head">
          <span className="sec-no">3.</span>
          <span>How vet402 counts</span>
        </h2>
        <p className="doc-p">{DISPUTES_MEASUREMENT_TECHNIQUE}</p>
        <p className="doc-p">
          The counts at receipt are the ones vet402 read on the day the dispute arrived and are fixed. The counts after the
          decision are read from the database for each rendering. A listing removed from its catalog leaves the counts. The
          decision takes effect when the code that carries it is deployed, and that time is shown with each dispute.
        </p>

        <p className="doc-p mt-8">
          Source:{" "}
          <a href={DISPUTES_JSON_PATH} className="doc-link">
            {DISPUTES_JSON_PATH}
          </a>{" "}
          ({DATA_LICENSE_URL}). Methodology:{" "}
          <Link href="/observatory/methodology" className="doc-link">
            observatory methodology
          </Link>
          . Listed price vs live 402:{" "}
          <Link href="/x402/bazaar-price-drift" className="doc-link">
            CDP Bazaar listed price vs live x402 price
          </Link>
          .{" "}
          {readAt
            ? citeAs("x402 seller disputes", `${SITE_URL}${DISPUTES_JSON_PATH}`, readAt)
            : citeAs("x402 seller disputes", `${SITE_URL}${DISPUTES_JSON_PATH}`)}
        </p>
      </article>
    </main>
  );
}
