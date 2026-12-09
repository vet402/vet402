import { RelyFacts } from "@/components/site/RelyFacts";
import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { TableScroll } from "@/components/site/TableScroll";
import {
  L1_FRESH_DAYS,
  L1_PAID_UNDELIVERED_BLOCK,
  L1_WINDOW_DAYS,
} from "@/lib/decision/rules";
import { publicRulesVersion } from "@/lib/decision/rules-version-public";
import { ASYNC_FINAL_FAILURE_CONDITION_TEXT, VERDICT_DOCS } from "@/lib/decision/rules-text";
import { verdictTableRows } from "@/lib/decision/verdict-table";
import { breadcrumbJsonLd, pageMetadata } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";

const PATH = "/how-verdicts-work";
const PAGE_DATE = "2026-12-09";

export const metadata: Metadata = pageMetadata({
  title: "How vet402 verdicts work",
  description:
    "What L0 through L2 measure before an ALLOW, WARN, or BLOCK recommendation, which reason codes move the answer, and what vet402 does not use in a verdict.",
  path: PATH,
  markdown: true,
});

function ReasonTable({
  caption,
  rows,
}: {
  caption: string;
  rows: readonly { code: string; meaning: string }[];
}) {
  return (
    <TableScroll label={caption}>
      <table className="fact-table">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Code</th>
            <th scope="col">Meaning</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.code}>
              <td>
                <code>{r.code}</code>
              </td>
              <td>{r.meaning}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroll>
  );
}

export default async function HowVerdictsWorkPage() {
  const at = new Date();
  const rulesVersion = publicRulesVersion(at);
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const tables = verdictTableRows();
  const paidUndeliveredBlockWord = L1_PAID_UNDELIVERED_BLOCK === 2 ? "two" : String(L1_PAID_UNDELIVERED_BLOCK);
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "How verdicts work", path: PATH },
  ]);

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet space-y-8 text-[0.8125rem] text-brand">
        <script
          type="application/ld+json"
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }}
        />

        <div className="page-meta">
          <div className="page-meta-col">
            <span>Page: how-verdicts-work</span>
            <span>
              Rules: <span className="text-signal">{rulesVersion}</span>
            </span>
          </div>
          <div className="page-meta-col">
            <span>vet402</span>
            <span>{PAGE_DATE}</span>
          </div>
        </div>

        <h1 className="page-title mt-8">How vet402 verdicts work</h1>
        <p className="doc-p">
          A seller check answers ALLOW, WARN, or BLOCK from recorded measurements and the published rules.
          Full rules live in the{" "}
          <Link href="/observatory/methodology" className="doc-link">
            methodology
          </Link>{" "}
          and the{" "}
          <Link href="/docs/api#reason-codes" className="doc-link">
            reason-code table
          </Link>
          . This page is a short map of the five questions behind those codes.
        </p>

        {/* 2026-12-09: ためらわなくてよい理由を、番号付きの5問の前に置く */}
        <section aria-labelledby="hvw-rely" className="mt-8">
          <RelyFacts headingId="hvw-rely" headingClassName="sec-head" />
        </section>

        <section className="space-y-2">
          <h2 className="sec-head">
            <span className="sec-no">1.</span>
            <span>Before paying (L0)</span>
          </h2>
          <p className="doc-p">
            An L0 probe sends one unpaid request to a catalog-listed endpoint. vet402 records whether HTTP 402 came
            back, whether the challenge parses, and whether price, asset, network and payTo match what the catalog
            declares. Two failures in a row can read as fail. Without purchasing, vet402 cannot see whether the
            endpoint delivers what it sells or how it behaves after payment. An endpoint with L0 pass has a standing
            payment wall, nothing more.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="sec-head">
            <span className="sec-no">2.</span>
            <span>Paid and delivered (L1)</span>
          </h2>
          <p className="doc-p">
            An L1 purchase is a real transaction under vet402&apos;s own User-Agent. vet402 signs, pays when the chain
            allows, and records what came back: settlement on-chain, HTTP status, and whether a non-empty 2xx other than
            202 Accepted arrived. Facts in the last {L1_WINDOW_DAYS}-day window feed the recommendation. Missing purchase
            evidence, stale delivery, money that moved without delivery, and similar patterns each carry their own
            reason codes in the tables below.
          </p>
          <p className="doc-p">
            A 202 Accepted means the seller took the job and will finish it later. vet402 fetches the result URL in its
            body without paying. Since rules 2026-12-09.1, when vet402 fetched that URL itself and the final answer said
            the job failed or was cancelled, the purchase is a failure on the seller&apos;s
            side once vet402 can show from the row that the failure was not its own, and it is confirmed only when such a
            failure is seen on two different UTC days. A 202 vet402 could not fetch, one it stopped fetching before a
            final answer, and one bought from an unlisted wallet stay result unseen, a WARN that never counts against
            the seller.{" "}
            {ASYNC_FINAL_FAILURE_CONDITION_TEXT}
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="sec-head">
            <span className="sec-no">3.</span>
            <span>As promised (L2)</span>
          </h2>
          <p className="doc-p">
            L2 runs when the paid request in the same purchase answered 2xx other than 202 Accepted. A 202 Accepted whose result vet402 later fetched and found complete counts as delivered for L1 since rules 2026-12-08.2. Since rules 2026-12-09.1 that result counts only when it carries something other than status words (an answer such as {'{"status":"done"}'} alone does not), and L2 checks the body of that result, because the paid response body is only the 202 receipt. A 202 delivered before 2026-12-09.1 keeps no L2 reading. vet402 checks
            whether the delivered body carries the keys the seller&apos;s output declaration marks as required. It does not
            judge whether the values are correct. A listing with no declaration to check against reads undeclared. A body
            vet402 has not yet compared against a declaration reads not checked.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="sec-head">
            <span className="sec-no">4.</span>
            <span>Correct answer (L3, listed fields)</span>
          </h2>
          <p className="doc-p">
            For a few fields where the right answer can be read from sources that have nothing to do with the seller
            (crypto prices, exchange rates, Base gas, Base balances), vet402 is preparing a check that compares the
            stored paid response with those sources at the time of the response. It makes no extra purchase. When a
            source cannot be read, the result is not checked. It is off by default and does not change ALLOW, WARN, or
            BLOCK.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="sec-head">
            <span className="sec-no">5.</span>
            <span>Demand shape</span>
          </h2>
          <p className="doc-p">
            Seller facts carry <code>demand_shape</code>: distinct payers, the top payer&apos;s share, HHI and the
            repeat payer share over a rolling window, with vet402&apos;s own purchases left out. It shows the shape of demand and
            is not a finding of fraud. It does not enter the ALLOW, WARN, or BLOCK recommendation. The same is true for
            refund totals on Base and the informational <code>seller_refunded_failures</code> reason code.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="sec-head">ALLOW, WARN, and BLOCK</h2>
          <p className="doc-p">
            Rules version <code>{rulesVersion}</code> (also <code>rules_version</code> on keyed responses).{" "}
            {VERDICT_DOCS.ALLOW} {VERDICT_DOCS.WARN} {VERDICT_DOCS.BLOCK}
          </p>
          <p className="doc-p">
            ALLOW needs L0 pass, a delivery counted within {L1_FRESH_DAYS} days unless you opted in with{" "}
            <code>allow_without_l1</code>, and no code in the BLOCK or WARN tables below. Money that moved without
            delivery becomes a BLOCK only when {paidUndeliveredBlockWord} or more seller-side attempts since the last
            delivery cross that line in the published rules.
          </p>

          <ReasonTable caption="BLOCK reason codes" rows={tables.block} />
          <ReasonTable caption="WARN reason codes" rows={tables.warn} />
          <ReasonTable caption="WARN or BLOCK reason codes" rows={tables.warnOrBlock} />
          <ReasonTable
            caption="Informational reason codes (no effect on the verdict)"
            rows={tables.informational}
          />
        </section>
      </article>
    </main>
  );
}