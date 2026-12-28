import type { Metadata } from "next";
import { isRecordsUnread, readRecord } from "@/lib/public/records-read";
import { PublicRecordsFailedPage } from "@/components/site/PublicRecordsFailedPage";
import Link from "next/link";
import { headers } from "next/headers";
import { articleJsonLd, breadcrumbJsonLd, pageMetadata } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { getObservatoryStatsCached } from "@/lib/observatory/cached-reads";
import { TableScroll } from "@/components/site/TableScroll";
import { freeRangeSentence } from "@/lib/api/keyless-limits";
import { WAYS_LEAD, WAYS_TABLE_HEAD, WAYS_TABLE_NOTE, WAYS_TABLE_ROWS } from "@/lib/x402/ways-to-check-table";
import { CHECK_SELLER } from "@/components/site/x402-answers";

const PATH = "/x402/ways-to-check-a-seller";
// 2026-12-08 監査 N-9: /x402/check-a-seller（手順の意図）と取り合わないよう、比較の意図に寄せる。
const TITLE = "x402 seller checks compared: x402scan, Watch402, vet402 | vet402";
const H1 = "Ways to check an x402 seller before paying";
const DESCRIPTION =
  "Five ways to learn about an x402 seller before paying: the payment flow, the 402 response, public indexes, and vet402 purchase records.";

const CITED_2026_11_15 = "2026-11-15 UTC";

export const metadata: Metadata = {
  ...pageMetadata({
    title: TITLE,
    description: DESCRIPTION,
    path: PATH,
  }),
  title: { absolute: TITLE },
};

export default async function WaysToCheckSellerPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const statsRead = await readRecord(() => getObservatoryStatsCached());
  if (isRecordsUnread(statsRead)) {
    return <PublicRecordsFailedPage title={H1} />;
  }
  const stats = statsRead;
  const article = articleJsonLd({
    headline: H1,
    description: DESCRIPTION,
    path: PATH,
    datePublished: "2026-11-16",
  });
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "x402", path: "/x402" },
    { name: "Ways to check a seller", path: PATH },
  ]);

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet">
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(article) }} />
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }} />

        <div className="page-meta">
          <div className="page-meta-col">
            <span>Before an agent pays</span>
          </div>
          <div className="page-meta-col">
            <span>vet402</span>
            <span>2026-11-16</span>
          </div>
        </div>

        <h1 className="page-title mt-8">{H1}</h1>
        <p className="doc-p">{WAYS_LEAD}</p>
        <TableScroll label="Kinds of x402 seller checks compared">
          <table className="fact-table">
            <caption className="sr-only">Kinds of x402 seller checks compared</caption>
            <thead>
              <tr>
                {WAYS_TABLE_HEAD.map((h) => (
                  <th key={h} scope="col">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {WAYS_TABLE_ROWS.map((row) => (
                <tr key={row[0]}>
                  {row.map((cell, i) => (
                    <td key={WAYS_TABLE_HEAD[i]} className={i === 0 ? "min-w-28" : i === 2 || i === 3 ? "min-w-56" : "min-w-32"}>
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
        <p className="doc-p">
          {WAYS_TABLE_NOTE} {freeRangeSentence()}
        </p>
        <p className="doc-p">
          Each option below states what to look at, when to look at it, and where the description comes from.
        </p>
        <h2 className="sec-head">
          <span className="sec-no">1.</span>
          <span>Pay and read the response</span>
        </h2>
        <p className="doc-p">
          In the x402 flow, the buyer pays and then reads the response. Use this when you are already in a payment flow and need the post-payment body.
        </p>
        <p className="doc-p text-brand-lift">
          Source:{" "}
          <a href="https://docs.x402.org/" className="underline">
            docs.x402.org
          </a>{" "}
          (retrieved {CITED_2026_11_15})
        </p>

        <h2 className="sec-head">
          <span className="sec-no">2.</span>
          <span>Read the 402 yourself</span>
        </h2>
        <p className="doc-p">
          The 402 response carries price, payTo, network, and scheme. Look at this before signing, to see what the wall declared.
        </p>
        <p className="doc-p text-brand-lift">
          Source:{" "}
          <a href="https://docs.x402.org/" className="underline">
            docs.x402.org
          </a>{" "}
          (retrieved {CITED_2026_11_15})
        </p>

        <h2 className="sec-head">
          <span className="sec-no">3.</span>
          <span>x402scan</span>
        </h2>
        <p className="doc-p">Look at the public index when I want a cross-seller view of activity and origins.</p>
        <blockquote className="doc-p border-l-2 border-brand-lift pl-4 text-brand">
          <p>Explore the x402 ecosystem. View transactions, sellers, origins and resources.</p>
        </blockquote>
        <p className="doc-p text-brand-lift">
          Source: meta description on{" "}
          <a href="https://www.x402scan.com/" className="underline">
            x402scan.com
          </a>{" "}
          (retrieved {CITED_2026_11_15})
        </p>

        <h2 className="sec-head">
          <span className="sec-no">4.</span>
          <span>Watch402</span>
        </h2>
        <p className="doc-p">Look at the public listing index when I want Bazaar listings checked on a schedule.</p>
        <blockquote className="doc-p border-l-2 border-brand-lift pl-4 text-brand">
          <p>Every x402 listing on the Bazaar, checked daily. Publicly.</p>
        </blockquote>
        <p className="doc-p text-brand-lift">
          Source: heading on{" "}
          <a href="https://watchx402.com/" className="underline">
            watchx402.com
          </a>{" "}
          (retrieved {CITED_2026_11_15})
        </p>

        <h2 className="sec-head">
          <span className="sec-no">5.</span>
          <span>vet402</span>
        </h2>
        <p className="doc-p">
          vet402 pays with real x402 purchases and publishes the outcome of each purchase as a record. Use this when you want purchase outcomes vet402 measured with its own money.
        </p>
        {stats ? (
          <p className="doc-p">
            as of {stats.readAt.slice(0, 10)} UTC, the public register lists {stats.activeEndpoints.toLocaleString()} active
            records vet402 can probe and buy from.
          </p>
        ) : null}
        <p className="doc-p">
          <Link href={CHECK_SELLER.path} className="underline">
            {CHECK_SELLER.h1}
          </Link>
          {" · "}
          <Link href="/observatory" className="underline">
            Observatory
          </Link>
        </p>

        <p className="doc-p mt-8 text-brand-lift">Records are measurements. They are not a guarantee.</p>
      </article>
    </main>
  );
}