import { RelyFacts } from "@/components/site/RelyFacts";
import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { TableScroll } from "@/components/site/TableScroll";
import { MIN_SAMPLE } from "@/lib/scoring/accuracy";
import { L1_DELIVERED_RATE_ROWS } from "@/lib/observatory/l1-delivered-rates-copy";
import {
  L1_FRESH_DAYS,
  L1_PAID_UNDELIVERED_BLOCK,
  L1_WINDOW_DAYS,
} from "@/lib/decision/rules";
import { L2_EXAMPLE_KEYS_RULES_ROW } from "@/lib/decision/rules-version";
import { publicRulesVersion } from "@/lib/decision/rules-version-public";
import { ASYNC_FINAL_FAILURE_CONDITION_TEXT, VERDICT_DOCS } from "@/lib/decision/rules-text";
import { paymentGuardTableRows } from "@/lib/decision/warn-payment-guards";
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
  const wideShare = L1_DELIVERED_RATE_ROWS[0];
  const middleShare = L1_DELIVERED_RATE_ROWS[1];
  const finalShare = L1_DELIVERED_RATE_ROWS[2];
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
            whether the delivered body carries the keys the seller&apos;s output declaration marks as required. When the
            seller&apos;s live 402 shows an output example and the catalog also declares an output, vet402 compares the
            body with the top-level keys of that example. An example shows one answer and is not a required mark. Since
            rules {L2_EXAMPLE_KEYS_RULES_ROW.version}, when the missing keys come from the example and the catalog marks
            none of them as required, the answer is a WARN with <code>l2_example_mismatch</code>. When a missing key is
            one the catalog marks as required, the answer stays a BLOCK. The names of the missing keys are
            in <code>facts.l2.missing_keys</code>. vet402 does not judge whether the values are correct. A listing with
            no declaration to check against reads undeclared. A body vet402 has not yet compared against a declaration
            reads not checked.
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
          <TableScroll label="Default payment behaviour by integration">
            <table className="fact-table">
              <thead>
                <tr>
                  <th scope="col">Function</th>
                  <th scope="col">ALLOW</th>
                  <th scope="col">WARN</th>
                  <th scope="col">BLOCK</th>
                  <th scope="col">No record (Base)</th>
                  <th scope="col">No record (Solana)</th>
                  <th scope="col">Unreadable</th>
                  <th scope="col">Terms mismatch</th>
                </tr>
              </thead>
              <tbody>
                {paymentGuardTableRows().map((row) => (
                  <tr key={row.id}>
                    <td>{row.label}</td>
                    <td>{row.allow}</td>
                    <td>{row.warn}</td>
                    <td>{row.block}</td>
                    <td>{row.unlistedBase}</td>
                    <td>{row.unlistedSolana}</td>
                    <td>{row.unreadable}</td>
                    <td>{row.termsMismatch}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
          <p className="doc-p">
            ALLOW needs L0 pass, a delivery counted within {L1_FRESH_DAYS} days unless you opted in with{" "}
            <code>allow_without_l1</code>, and no code in the BLOCK or WARN tables below. Money that moved without
            delivery becomes a BLOCK only when {paidUndeliveredBlockWord} or more seller-side attempts since the last
            delivery cross that line in the published rules.
          </p>
          <p className="doc-p">
            One counted delivery inside those {L1_FRESH_DAYS} days can be ALLOW, when L0 passed and no BLOCK or WARN
            code applies. One purchase is a thin measurement. It is not a guarantee that the next call will deliver. If
            the latest counted attempt failed, the answer is WARN (<code>l1_latest_failed</code>) even when an earlier
            delivery in the window exists. One seller-side attempt that moved money and did not deliver is WARN. It
            becomes BLOCK at {paidUndeliveredBlockWord} or more such attempts after the last delivery. A delivery older
            than {L1_FRESH_DAYS} days is WARN (<code>l1_stale</code>). <code>allow_without_l1</code> waives a missing or
            stale delivery. It does not waive a failed attempt.
          </p>

          <h2 className="sec-head">Which delivered share to read first</h2>
          <p className="doc-p">
            <Link href="/observatory/state" className="doc-link">
              /observatory/state
            </Link>{" "}
            shows three delivered shares from <code>l1Rates</code> on{" "}
            <code>GET /api/v1/observatory/state</code>. They share one numerator, <code>l1.delivered</code>. The home
            page shows <code>l1.delivered</code> over <code>l1.settled</code> instead. Of the three, read{" "}
            <strong>{wideShare.heading}</strong> first. Its denominator keeps held attempts and attempts awaiting an
            on-chain re-read, and takes out settled rows whose result vet402 did not see. Read{" "}
            <strong>{finalShare.heading}</strong> second. That denominator also takes out held attempts and attempts
            awaiting an on-chain re-read. <strong>{middleShare.heading}</strong> sits between them: held attempts are
            out, and attempts awaiting an on-chain re-read stay in. The percentages differ because the denominators
            differ. Cite <code>retrievedAt</code> from that JSON. These shares measure purchases vet402 made. They are
            not a guarantee of the next payment.
          </p>

          <h2 className="sec-head">What resolvedVerdicts counts</h2>
          <p className="doc-p">
            <code>GET /api/v1/accuracy</code> reports <code>resolvedVerdicts</code> for a rolling window (
            <code>windowDays</code> on the JSON). A verdict counts as resolved when a trust event for an agent or a
            wallet has an outcome classified good or bad. Neutral outcomes, including a dormant wallet, an ownership
            change, <code>other</code>, and any type the classifier does not know, do not resolve. Rows from the
            operator benchmark are left out of this count. When <code>resolvedVerdicts</code> is 0, the window holds no
            such good or bad outcome. That figure does not describe x402 seller checks. Seller ALLOW, WARN, and BLOCK
            come from purchase records, which this counter does not read. A rate for a bucket is published at{" "}
            {MIN_SAMPLE} or more resolved verdicts in that bucket. Below that the rate is null. This page states no
            date for a first resolved verdict.
          </p>
          <p className="doc-p">
            <code>operatorBenchmark</code> on the same JSON is a separate scan vet402 runs on a fixed set of labeled
            addresses. It is not a sample of customer calls. A detection rate on addresses vet402 chose is not a
            guarantee about other addresses. The human page is{" "}
            <Link href="/accuracy" className="doc-link">
              /accuracy
            </Link>
            .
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