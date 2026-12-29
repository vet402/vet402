import type { Metadata } from "next";
import { readDecoration } from "@/lib/public/records-read";
import Link from "next/link";
import { headers } from "next/headers";
import { GUIDE_CHAINS } from "@/components/site/x402-guides";
import { articleJsonLd, breadcrumbJsonLd, citeAs, DATA_LICENSE_URL, pageMetadata } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { SITE_URL } from "@/lib/site-url";
import { getObservatoryStatsCached } from "@/lib/observatory/cached-reads";
import { deliveredRates } from "@/lib/observatory/delivered-rates";
import { formatPct1 } from "@/lib/util/pct";
import { TableScroll } from "@/components/site/TableScroll";
import { MetricGlossaryLink } from "@/components/observatory/MetricGlossaryLink";

const PAGE_DESCRIPTION =
  "x402 is an open HTTP 402 payment standard for AI agents. How a payment works, its payment schemes, who maintains it, and live data from real x402 purchases.";

export const metadata: Metadata = pageMetadata({
  title: "What is x402? How it works, with live payment data",
  description: PAGE_DESCRIPTION,
  path: "/x402",
});

export const revalidate = 600;

const FAQ = [
  {
    question: "What is x402?",
    answer:
      "x402 is an open standard for paying for HTTP requests. A server answers 402 Payment Required with payment terms, and the client pays and repeats the request with proof of payment.",
  },
  {
    question: "Is x402 a token?",
    answer:
      "No. x402 is a protocol. Payments use existing assets such as USDC. Tokens that use the x402 name are not part of the standard.",
  },
  {
    question: "Who created x402?",
    answer: "Coinbase created x402 and contributed it to the x402 Foundation, which operates under the Linux Foundation.",
  },
  {
    question: "Which networks does x402 support?",
    answer:
      "The exact scheme has specifications for EVM chains, Solana, Stellar, XRPL, Algorand, Aptos, Sui, NEAR, TON, Hedera, Starknet, Cardano and more. vet402 buys on the chains listed above.",
  },
  {
    question: "Can an x402 payment be refunded?",
    answer:
      "Under the exact scheme a settled payment is final. By default the exact scheme settles only after the seller's handler succeeds, so a failed call is not charged. The auth-capture scheme adds capture and refund within the deadlines the payment sets, and void while a hold remains. Details are at vet402.com/x402/refunds.",
  },
  {
    question: "How can an agent know an x402 seller will deliver?",
    answer:
      "x402 proves that a payment happened. To see what a seller returned, an agent can read vet402's records of real purchases from that seller before it pays.",
  },
] as const;

const SCHEME_NOTE =
  "Under exact, the payment is final once it settles. vet402's purchases tell a buyer what came back from a seller before it signs, which matters most under exact.";

export default async function X402PillarPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  // 件数は飾り。読めなくても説明は出す（その時は数を書かない）。
  const stats = await readDecoration(() => getObservatoryStatsCached(), null);
  const awaiting = stats?.l1.awaitingReread ?? 0;
  const rates = stats
    ? deliveredRates({
        attempts: stats.l1.attempts,
        delivered: stats.l1.delivered,
        inconclusive: stats.l1.inconclusive,
        awaitingReread: awaiting,
        settledResultUnseen: stats.l1.settledResultUnseen ?? 0,
      })
    : null;

  const headline = "x402: the HTTP 402 payment standard, explained with live data";
  const article = {
    ...articleJsonLd({
      headline,
      description: PAGE_DESCRIPTION,
      path: "/x402",
      datePublished: "2026-11-10",
      dateModified: stats?.readAt?.slice(0, 10) ?? "2026-11-10",
    }),
    about: { "@type": "Thing" as const, name: "x402" },
    // 2026-11-12 SEO: 数の出どころの Dataset は /observatory/state の 1 つだけ（impact と同じく 2 つ目を出さない）。
    // AI の出典向けに、この頁の数がその Dataset から来ることを isBasedOn で示す。
    isBasedOn: `${SITE_URL}/observatory/state`,
  };
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "x402", path: "/x402" },
  ]);
  const faqJsonLd = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map((item) => ({
      "@type": "Question",
      name: item.question,
      acceptedAnswer: { "@type": "Answer", text: item.answer },
    })),
  };

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet">
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(article) }} />
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }} />
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(faqJsonLd) }} />

        <div className="page-meta">
          <div className="page-meta-col">
            <span>x402 reference</span>
            <span>
              {stats ? (
                <>
                  Ledger read <time dateTime={stats.readAt}>{stats.readAt.slice(0, 16).replace("T", " ")} UTC</time>
                </>
              ) : (
                "Ledger unread"
              )}
            </span>
          </div>
          <div className="page-meta-col">
            <span>vet402</span>
            <span>2026-11-10</span>
          </div>
        </div>

        <h1 className="page-title mt-8">{headline}</h1>
        <p className="doc-p">
          x402 is an open payment standard that lets a client, often an AI agent, pay for an HTTP request. The server
          answers 402 Payment Required with its terms, the client signs a payment, often in USDC, and sends the same
          request again with the payment attached. vet402 buys from x402 sellers and publishes what each purchase
          delivered, so this page pairs the explanation with live numbers from those purchases.
        </p>
        <h2 className="sec-head mt-8">
          <span>How an x402 payment works</span>
        </h2>
        <ol className="doc-p list-decimal pl-6 space-y-2">
          <li>The client requests a paid resource, for example an API endpoint.</li>
          <li>
            The server answers HTTP 402 with a PAYMENT-REQUIRED header. It carries base64 JSON with one or more accepted
            options: a scheme, a network, an asset, an amount and a recipient (payTo).
          </li>
          <li>The client picks an option, signs a payment payload and repeats the request with a PAYMENT-SIGNATURE header.</li>
          <li>
            The server, usually through a facilitator, verifies and settles the payment, then returns the resource with a
            PAYMENT-RESPONSE header that describes the settlement.
          </li>
        </ol>
        <p className="doc-p">
          A facilitator is a service that verifies and submits payments for one or more networks, so a resource server
          can accept x402 without running its own node. Header names are from x402 v2. Version 1 used X-PAYMENT and
          carried the terms in the response body.{" "}
          <Link href="https://github.com/x402-foundation/x402/blob/main/specs/x402-specification-v2.md" className="doc-link">
            x402 v2 specification
          </Link>
        </p>

        <h2 className="sec-head mt-8">
          <span>Payment schemes</span>
        </h2>
        <TableScroll label="x402 payment schemes">
          <table className="fact-table">
            <caption className="sr-only">x402 payment schemes</caption>
            <thead>
              <tr>
                <th scope="col">Scheme</th>
                <th scope="col">What it does</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>exact</td>
                <td>
                  Transfers a fixed amount that the server knows in advance. It moves once and the scheme has no refund
                  step.
                </td>
              </tr>
              <tr>
                <td>upto</td>
                <td>
                  Authorizes up to a maximum amount. The server charges the actual amount at settlement, for usage based
                  pricing.
                </td>
              </tr>
              <tr>
                <td>batch-settlement</td>
                <td>
                  The client gives a signed payment commitment, access is granted at once, and the transfer settles later
                  in a batch defined by the network.
                </td>
              </tr>
              <tr>
                <td>auth-capture</td>
                <td>
                  The client authorizes a maximum. The server can hold the payment, capture or refund it within the
                  deadlines the payment sets, and void a hold while it remains. The client can reclaim a hold the server
                  never captured. See{" "}
                  <Link href="/x402/refunds" className="doc-link">
                    x402 refunds
                  </Link>
                  .
                </td>
              </tr>
            </tbody>
          </table>
        </TableScroll>
        <p className="doc-p">
          {SCHEME_NOTE}{" "}
          <Link href="https://github.com/x402-foundation/x402/tree/main/specs/schemes" className="doc-link">
            Scheme specifications
          </Link>
        </p>

        <h2 className="sec-head mt-8">
          <span>Who maintains x402</span>
        </h2>
        <p className="doc-p">
          Coinbase contributed the x402 protocol to the x402 Foundation, which the Linux Foundation announced as
          operational on July 14, 2026. The Foundation runs the protocol under open governance. The specification and
          reference SDKs live in the x402-foundation/x402 repository on GitHub.{" "}
          <Link
            href="https://x402.org/linux-foundation-announces-operational-launch-of-x402-foundation-to-standardize-internet-native-payments-for-ai-agents-and-applications/"
            className="doc-link"
          >
            x402.org announcement
          </Link>
          ,{" "}
          <Link href="https://github.com/x402-foundation/x402" className="doc-link">
            GitHub repository
          </Link>
          ,{" "}
          <Link href="https://docs.x402.org" className="doc-link">
            docs.x402.org
          </Link>
          . vet402 is an independent measurement service and is not part of the x402 Foundation.
        </p>

        <h2 className="sec-head mt-8">
          <span>Live data: what x402 sellers delivered</span>
        </h2>
        {stats && rates ? (
          <>
            <p className="doc-caption">
              As of{" "}
              <time dateTime={stats.readAt}>{stats.readAt.slice(0, 16).replace("T", " ")} UTC</time>
            </p>
            <p className="doc-p">
              <MetricGlossaryLink id="l1-settled" className="underline" /> means vet402 re-read the transfer on chain.{" "}
              <MetricGlossaryLink id="l1-delivered" className="underline" /> means the payment settled and the paid
              request answered 2xx, other than 202 Accepted, with a non-empty body.
            </p>
            <ul className="doc-p list-none space-y-1">
              <li>
                <MetricGlossaryLink id="l1-attempts" className="underline" />: {stats.l1.attempts.toLocaleString()}
              </li>
              <li>
                <MetricGlossaryLink id="l1-settled" className="underline" />: {stats.l1.settled.toLocaleString()}
              </li>
              <li>
                <MetricGlossaryLink id="l1-delivered" className="underline" />: {stats.l1.delivered.toLocaleString()}
              </li>
              <li>
                {rates.denominators.finalOutcome > 0 ? (
                  <>
                    Delivered share: {formatPct1(stats.l1.delivered, rates.denominators.finalOutcome)} of{" "}
                    {rates.denominators.finalOutcome.toLocaleString()} purchases with a final outcome
                  </>
                ) : (
                  <>Delivered share: not available until a purchase has a final outcome</>
                )}
              </li>
              <li>
                <MetricGlossaryLink id="l1-endpointsDelivered" className="underline" />:{" "}
                {stats.l1.endpointsDelivered.toLocaleString()}
              </li>
            </ul>
            {stats.l1.byChain.length > 0 ? (
              <TableScroll label="L1 purchases by chain">
                <table className="fact-table">
                  <caption className="sr-only">L1 purchases by chain</caption>
                  <thead>
                    <tr>
                      <th scope="col">Chain</th>
                      <th scope="col" className="num">
                        Purchases
                      </th>
                      <th scope="col" className="num">
                        Delivered
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {stats.l1.byChain.map((c) => (
                      <tr key={c.chain}>
                        <td>
                          {c.label === "Tempo" ? `${c.label} (MPP)` : c.label || c.chain}
                        </td>
                        <td className="num">{c.attempts.toLocaleString()}</td>
                        <td className="num">{c.delivered.toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            ) : null}
            <p className="doc-p">
              <Link href="/observatory/state" className="doc-link">
                Full state of x402
              </Link>
              ,{" "}
              {/* API route, not a page: a plain anchor avoids an RSC prefetch that answers 400. */}
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
              <a href="/api/v1/observatory/state" className="doc-link">
                State API (JSON)
              </a>
              ,{" "}
              <a href="/api/v1/observatory/export.csv" className="doc-link">
                Purchases as CSV
              </a>
              ,{" "}
              <Link href="/x402/report/2026-11" className="doc-link">
                State of x402: November 2026
              </Link>
              .{" "}
              <Link href={DATA_LICENSE_URL} className="doc-link">
                Data under CC BY 4.0.
              </Link>
            </p>
            <p className="doc-p doc-caption">
              Cite as: {citeAs("observatory", `${SITE_URL}/api/v1/observatory/state`, stats.readAt.slice(0, 10))}
            </p>
          </>
        ) : (
          <p className="doc-p">The ledger could not be read for this rendering, so no counts are shown.</p>
        )}

        <h2 className="sec-head mt-8">
          <span>Check an x402 seller before paying</span>
        </h2>
        <p className="doc-p">
          A 402 tells a buyer the price and the recipient. It does not say what will come back. Before an agent signs,
          it can read what vet402 received when it paid the same seller, and compare the 402 in hand with the terms of
          the last purchase that delivered.{" "}
          <Link href="/x402/check-a-seller" className="doc-link">
            How to check a seller
          </Link>
          ,{" "}
          <Link href="/x402/ways-to-check-a-seller" className="doc-link">
            Ways to check an x402 seller before paying
          </Link>
          ,{" "}
          <Link href="/x402/seller-reputation-api" className="doc-link">
            x402 seller reputation API
          </Link>
          ,{" "}
          <Link href="/x402/trust-score" className="doc-link">
            x402 trust score
          </Link>
          ,{" "}
          <Link href="/x402/agent-payment-safety" className="doc-link">
            Stop an agent before it pays
          </Link>
          ,{" "}
          <Link href="/docs/mcp" className="doc-link">
            x402 MCP server
          </Link>
          ,{" "}
          <Link href="/docs/api" className="doc-link">
            Decision API
          </Link>
          ,{" "}
          <Link href="/erc-8004" className="doc-link">
            ERC-8004 reputation feedback from x402 payments
          </Link>
          , and{" "}
          <Link href="/blog/do-x402-sellers-deliver-after-payment-2026-11" className="doc-link">
            do x402 sellers deliver after payment
          </Link>
          .
        </p>
        <p className="doc-p">Answers to common questions:</p>
        <ul className="flex list-none flex-wrap gap-x-5">
          <li>
            <Link href="/blog/how-to-check-an-x402-api-before-paying" className="doc-link inline-flex min-h-11 items-center">
              Is an x402 API legit?
            </Link>
          </li>
          <li>
            <Link href="/blog/which-x402-apis-actually-work" className="doc-link inline-flex min-h-11 items-center">
              Which x402 APIs actually work?
            </Link>
          </li>
          <li>
            <Link href="/blog/x402-paid-but-no-response" className="doc-link inline-flex min-h-11 items-center">
              x402 paid but no response
            </Link>
          </li>
          <li>
            <Link href="/errors/x402-keeps-returning-402-after-payment" className="doc-link inline-flex min-h-11 items-center">
              x402 keeps returning 402 after payment
            </Link>
          </li>
        </ul>

        <h2 className="sec-head mt-8">
          <span>x402 by chain</span>
        </h2>
        <p className="doc-p">Assets, networks and live counts for each chain vet402 buys on.</p>
        <p className="doc-p">
          {GUIDE_CHAINS.map((c, i) => (
            <span key={c.slug}>
              {i > 0 ? ", " : ""}
              <Link href={`/x402/chains/${c.slug}`} className="doc-link">
                {c.publicName}
              </Link>
            </span>
          ))}
          ,{" "}
          <Link href="/x402/chains" className="doc-link">
            All chains
          </Link>
          ,{" "}
          <Link href="/x402/stablecoin-payments" className="doc-link">
            Stablecoin payments over x402
          </Link>
        </p>

        <h2 className="sec-head mt-8">
          <span>Questions about x402</span>
        </h2>
        <dl className="space-y-6">
          {FAQ.map((item) => (
            <div key={item.question}>
              <dt className="font-medium text-brand-deep">{item.question}</dt>
              <dd className="doc-p mt-1">{item.answer}</dd>
            </div>
          ))}
        </dl>
      </article>
    </main>
  );
}