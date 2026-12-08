import type { Viewport } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { Inter } from "next/font/google";
import { fragmentMono, martianMono } from "./fonts";
import TrackView from "@/components/site/TrackView";
import TrackedLink from "@/components/site/TrackedLink";
import OutboundAnchor from "@/components/site/OutboundAnchor";
import { HomeLivenessNote } from "@/components/site/StatusBanner";
import { BILLING_PLANS, isStripeConfigured } from "@/lib/billing/plans";
import { SITE_URL } from "@/lib/site-url";
import { isPublicExplorerTxUrl } from "@/lib/observatory/chains";
import { HOME_OG_DESCRIPTION, HOME_OG_TITLE } from "@/lib/og/home-copy";
import { ORG_ALTERNATE_NAME, organizationJsonLd, pageMetadata, publisherOrg } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { getObservatoryStatsCached } from "@/lib/observatory/cached-reads";
import { deliveredRates } from "@/lib/observatory/delivered-rates";
import { L1DeliveredRatesTable } from "@/components/observatory/L1DeliveredRatesTable";
import { homeLedgerOf } from "@/components/site/HomeLedger";
import { getHomeExampleCached, cardDeliveredLabel, fmt, sellerRecordParts, utc } from "@/lib/observatory/home-example";
import { getHomeVerdictSamplesCached } from "@/lib/observatory/home-verdict-samples";
import { PasteCheck } from "@/components/site/home/PasteCheck";
import { HomeVerdictSamples } from "@/components/site/home/HomeVerdictSamples";
import HomePurchaseSparkline from "@/components/site/home/HomePurchaseSparkline";
import { HomeIndexedSellers } from "@/components/site/home/HomeIndexedSellers";
import { MetricGlossaryLink } from "@/components/observatory/MetricGlossaryLink";
import { FIRST_SETTLED_AT as GLOSSARY_FIRST_SETTLED } from "@/lib/observatory/metrics-glossary";
import s from "./home.module.css";

export const metadata = pageMetadata({
  title: HOME_OG_TITLE,
  description: HOME_OG_DESCRIPTION,
  path: "/",
  perRouteOgImage: true,
  languages: {
    en: SITE_URL,
    ja: `${SITE_URL}/ja`,
    "x-default": SITE_URL,
  },
});

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#090909" },
  ],
};

/* vet402 front page, DIRECTION CONTRACT (2026-11-08, owner 11/07 23:41 and 23:49)

   THESIS   The safety layer between agents that pay and APIs that get paid, said in one
            line, then proved with one real purchase. Refuses the old memo-as-front-page
            and the SaaS card grid.
   WORLD    Neutral greys only (R = G = B). Light: white, #000 and #333 ink, #f7f7f7 and
            #dedede hairlines. Dark: #090909, four greys, white rules at low alpha. Inter for
            words, Fragment Mono only for hosts, transactions and table numbers.
   STORY    What it is, that it is real (a purchase card and counts with a read time), what
            goes wrong, where it sits, what is live and what is coming, then the open data.
   FIRST    Headline, one sentence, two ways in (buyer, seller). Right: the latest real
   VIEWPORT purchase as a record. Under both: four counts from the state read and its time.
   SOURCE   .company/WORK_ORDERS.md "LP の見た目を一新する" in the operator repo. The full
            previous front page lives at /memo, unchanged. */

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

/** The first settled purchase in the public export (export.csv?days=365, read 2026-11-08). A past fact, so it is fixed. */
const FIRST_SETTLED_AT = GLOSSARY_FIRST_SETTLED;

function daysBetween(fromIso: string, toIso: string): number | null {
  const a = Date.parse(fromIso);
  const b = Date.parse(toIso);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null;
  return Math.floor((b - a) / 86_400_000);
}

const ENTRY_CARDS = [
  {
    title: "Before you pay",
    sentence: "Check what a seller delivered before an agent signs.",
    href: "/#lp-paste-url",
    event: "entry_before_pay" as const,
    linkLabel: "Check a seller",
  },
  {
    title: "While you pay",
    sentence: "The spend guard in @vet402/sdk caps each payment and refuses when a rule fails.",
    // 2026-11-10: #quickstart は判定 API の curl の手順で、spend guard の説明は #packages にある。
    href: "/docs/api#packages",
    event: "entry_while_pay" as const,
    linkLabel: "Spend guard in the SDK",
  },
  {
    title: "After you pay",
    sentence: "Public records list each purchase with its transaction and what came back.",
    href: "/observatory",
    event: "entry_after_pay" as const,
    linkLabel: "Observatory",
  },
] as const;

const USE_VET402_CARDS = [
  {
    title: "Paying agents",
    sentence: "Add the seller check before an agent signs an x402 payment.",
    href: "/connect",
    event: "home_cta" as const,
    props: { target: "connect_agent" as const },
    linkLabel: "Add this check to a paying agent",
  },
  {
    title: "API sellers",
    sentence: "Show buyers a public record badge on the API you sell.",
    href: "/docs/api#packages",
    event: "home_cta" as const,
    props: { target: "record_badge" as const },
    linkLabel: "Add a record badge to an API you sell",
  },
] as const;

const FOOT_MAIN = [
  { label: "Methodology", href: "/observatory/methodology" },
  { label: "State", href: "/observatory/state" },
  { label: "Docs", href: "/docs/api" },
  { label: "The memo", href: "/memo" },
  { label: "GitHub", href: "https://github.com/vet402/vet402" },
  // 2026-12-04: Privacy sits in the same row as GitHub.
  { label: "Privacy", href: "/legal/privacy" },
] as const;

export default async function Home() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const [stats, example, verdictSamples] = await Promise.all([
    getObservatoryStatsCached().catch(() => null),
    getHomeExampleCached().catch(() => null),
    getHomeVerdictSamplesCached().catch(() => null),
  ]);
  const ledger = homeLedgerOf(stats);
  const readAt = stats?.readAt ?? null;
  const days = readAt ? daysBetween(FIRST_SETTLED_AT, readAt) : null;
  const inconclusiveSettled = stats?.l1.inconclusiveSettled ?? 0;
  const endpointsPaid = stats && stats.l1.endpointsSettled > 0 ? stats.l1.endpointsSettled : null;
  // 2026-12-08.1: 引き算ではなく l1.settledNotDelivered（202・HTTP なしの結果未確認を外した数・用語集の定義）をそのまま出す。
  const notDelivered = ledger && stats ? stats.l1.settledNotDelivered : 0;
  const receipt = example?.receipt ?? null;
  const decision = example?.decision ?? null;
  const sellerLine = decision
    ? sellerRecordParts(decision.l1.delivered, decision.l1.attempts, decision.l1.windowDays)
    : null;
  const l1Rates =
    stats && stats.l1.attempts > 0
      ? deliveredRates({
          attempts: stats.l1.attempts,
          delivered: stats.l1.delivered,
          inconclusive: stats.l1.inconclusive,
          awaitingReread: stats.l1.awaitingReread ?? 0,
          settledResultUnseen: stats.l1.settledResultUnseen ?? 0,
        })
      : null;
  const organization = organizationJsonLd(
    "Independent verification of the x402 agent-payment economy. vet402 buys from x402 endpoints, re-reads each payment on-chain, records what came back, checks it against the seller's output declaration when there is one, and publishes the results. The records cover x402 payments for AI agents, including USDC where that is the pinned asset.",
  );
  // 2026-08-14 SEO/AEO: WebSite ノードが欠けていた（Organization と
  // SoftwareApplication はあった）。検索の sitelinks／エンティティ束ねに効く
  // 基本ノードで、publisher で Organization に結ぶ。site 内検索は無いので
  // potentialAction(SearchAction) は書かない（存在しない導線を主張しない）。
  const webSiteJsonLd = {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: "vet402",
    alternateName: ORG_ALTERNATE_NAME,
    url: SITE_URL,
    description: "Independent verification of x402 payments for AI agents.",
    publisher: publisherOrg(),
    inLanguage: "en",
    sameAs: organization.sameAs,
  };
  const softwareApplicationJsonLd = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "vet402",
    url: SITE_URL,
    applicationCategory: "DeveloperApplication",
    operatingSystem: "Web",
    description: String(metadata.description),
    // An Offer is a machine-readable assertion that a plan is purchasable at
    // this price — read by search engines and by the buying agents this product
    // exists to serve. The paid entries are therefore tied to whether checkout
    // can actually complete, the same `isStripeConfigured()` that gates the
    // billing API and the paid CTA. On 2026-09-01 production advertised Pro and
    // Scale while its checkout handed customers a TEST-mode Stripe page; the
    // plan table below stays (it describes the tiers, which exist) but the
    // purchase claim does not outlive the ability to honour it.
    offers: [
      {
        "@type": "Offer",
        name: BILLING_PLANS.free.name,
        price: "0",
        priceCurrency: "USD",
        description: `${BILLING_PLANS.free.monthlyLimit.toLocaleString()} score lookups / month`,
      },
      ...(isStripeConfigured()
        ? [
            {
              "@type": "Offer",
              name: BILLING_PLANS.pro.name,
              price: "49",
              priceCurrency: "USD",
              description: `${BILLING_PLANS.pro.monthlyLimit.toLocaleString()} score lookups / month`,
            },
            {
              "@type": "Offer",
              name: BILLING_PLANS.scale.name,
              price: "199",
              priceCurrency: "USD",
              description: `${BILLING_PLANS.scale.monthlyLimit.toLocaleString()} score lookups / month`,
            },
          ]
        : []),
    ],
  };

  return (
    <div className={`${inter.variable} ${martianMono.variable} ${fragmentMono.variable} ${s.lp}`}>
      <TrackView event="lp_view" withUtmSource />
      <script
        type="application/ld+json"
        nonce={nonce}
        suppressHydrationWarning
        dangerouslySetInnerHTML={{ __html: safeJsonLd(organization) }}
      />
      <script
        type="application/ld+json"
        nonce={nonce}
        suppressHydrationWarning
        dangerouslySetInnerHTML={{ __html: safeJsonLd(webSiteJsonLd) }}
      />
      <script
        type="application/ld+json"
        nonce={nonce}
        suppressHydrationWarning
        dangerouslySetInnerHTML={{
          __html: safeJsonLd(softwareApplicationJsonLd),
        }}
      />

      <main className={s.wrap}>
        <section aria-labelledby="lp-title" className={s.hero}>
          <div className={s.heroText}>
            <h1 id="lp-title" className={s.h1}>
              Know if an x402 seller delivers before your agent pays.
            </h1>
            {/* 2026-12-08 監査 r2 A−8: 代替（自分で払って試す）より何が速いかを h1 の直下に1行。数は公開 state の
                l1.endpointsSettled（描画時に読む）。読めないときは数の無い主張を出さず、行ごと出さない。
                語数は tests/home-density.test.ts の上限（main 157 語）に収める。 */}
            {endpointsPaid !== null && (
              <p className={s.quick}>
                Faster than a test payment: vet402 paid{" "}
                <span className={s.nowrap}>{fmt(endpointsPaid)}</span> endpoints. One GET returns the record.
              </p>
            )}
            <p className={s.lede}>
              vet402 pays x402 sellers with its own money and publishes what came back. Paste a URL to see the record.
              These are measurements, not a guarantee.
            </p>
            <PasteCheck cls={s} />
            <p className={s.forTypeRow}>
              <Link href="/for/agent-developers" className={s.forTypeLink}>
                For agent developers
              </Link>
              <span className={s.forTypeSep} aria-hidden="true">
                ·
              </span>
              <Link href="/for/wallets" className={s.forTypeLink}>
                For wallets
              </Link>
              <span className={s.forTypeSep} aria-hidden="true">
                ·
              </span>
              <Link href="/for/operators" className={s.forTypeLink}>
                For operators
              </Link>
            </p>
            <p className={s.body}>
              Read more:{" "}
              <Link href="/x402/seller-reputation-api" className={s.inlineLink}>
                x402 seller reputation API
              </Link>
              ,{" "}
              <Link href="/x402/trust-score" className={s.inlineLink}>
                x402 trust score
              </Link>
              , and{" "}
              <Link href="/blog/do-x402-sellers-deliver-after-payment-2026-11" className={s.inlineLink}>
                do x402 sellers deliver after payment
              </Link>
              .
            </p>
          </div>

          {receipt ? (
            <figure className={`${s.record} ${s.rise2}`} aria-labelledby="lp-record">
              <figcaption id="lp-record" className={s.recordHead}>
                <span>
                  <b>Latest purchase</b> by vet402
                </span>
                <time dateTime={receipt.attemptedAt}>{utc(receipt.attemptedAt, false)} UTC</time>
              </figcaption>
              <dl className={s.recordRows}>
                <div>
                  <dt>Seller</dt>
                  <dd className={s.mono}>{receipt.url}</dd>
                </div>
                <div>
                  <dt>Paid</dt>
                  <dd>
                    {receipt.amount} {receipt.asset} on {receipt.chain}
                  </dd>
                </div>
                <div>
                  <dt>Transaction</dt>
                  <dd className={s.mono}>
                    {isPublicExplorerTxUrl(receipt.txUrl) ? (
                      <a href={receipt.txUrl} className={s.inlineLink} rel="noopener" target="_blank">
                        {receipt.txShort}
                      </a>
                    ) : (
                      receipt.txShort
                    )}
                  </dd>
                </div>
                <div>
                  <dt>Delivered</dt>
                  <dd>
                    <b>{cardDeliveredLabel(receipt)}</b>
                    {receipt.httpStatus !== null ? <span className={s.mono}> · HTTP {receipt.httpStatus}</span> : null}
                  </dd>
                </div>
                {sellerLine ? (
                  <div>
                    <dt>This seller</dt>
                    <dd>
                      {sellerLine.lead}
                      <span className={s.nowrap}>{sellerLine.days}</span>
                      {sellerLine.tail}
                    </dd>
                  </div>
                ) : null}
              </dl>
              <p className={s.recordFoot}>
                A real row from the {}
                <a href="/api/v1/observatory/export.csv?days=1">public export</a>, not a sample. A seller check needs no
                key.
                {days !== null ? (
                  <>
                    {" "}
                    <MetricGlossaryLink id="days-running" className={s.inlineLink} />: {fmt(days)} since{" "}
                    {FIRST_SETTLED_AT.slice(0, 10)}.
                  </>
                ) : null}
              </p>
            </figure>
          ) : null}

          {ledger && readAt ? (
            <div className={s.heroFacts}>
              <dl className={s.facts} aria-label="The public ledger in four counts">
                <div className={s.fact}>
                  <dt>
                    <MetricGlossaryLink id="l1-settled" className={s.inlineLink} />
                  </dt>
                  <dd>{fmt(ledger.settled)}</dd>
                </div>
                <div className={s.fact}>
                  <dt>
                    <MetricGlossaryLink id="l1-delivered" className={s.inlineLink} />
                  </dt>
                  <dd>{fmt(ledger.delivered)}</dd>
                </div>
                <div className={s.fact}>
                  <dt>
                    <MetricGlossaryLink id="l1-settledNotDelivered" className={s.inlineLink}>
                      Settled, not delivered
                    </MetricGlossaryLink>
                  </dt>
                  <dd>{fmt(notDelivered)}</dd>
                </div>
                <div className={s.fact}>
                  <dt>
                    <MetricGlossaryLink id="l1-settledResultUnseen" className={s.inlineLink}>
                      Settled, result not seen
                    </MetricGlossaryLink>
                  </dt>
                  <dd>{fmt(stats?.l1.settledResultUnseen ?? 0)}</dd>
                </div>
                <div className={s.fact}>
                  <dt>
                    <MetricGlossaryLink id="l1-inconclusiveSettled" className={s.inlineLink}>
                      Settled, inconclusive (4xx)
                    </MetricGlossaryLink>
                  </dt>
                  <dd>{fmt(inconclusiveSettled)}</dd>
                </div>
              </dl>
              {l1Rates ? (
                <L1DeliveredRatesTable
                  delivered={stats!.l1.delivered}
                  rates={l1Rates}
                  className="mt-4"
                />
              ) : null}
              <p className={s.readAt}>
                Read from the {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
                <Link href="/observatory/state" className={s.inlineLink}>
                  public state page
                </Link>{" "}
                at{" "}
                <time dateTime={readAt}>
                  {ledger.readDate} {ledger.readTime} UTC
                </time>
                . Delivered means a non-empty 2xx. A 4xx is inconclusive, because it can come from the shape of
                vet402&apos;s own request.
                <HomeLivenessNote linkClassName={s.statusLink} />{" "}
                <a
                  href="https://creativecommons.org/licenses/by/4.0/"
                  className={s.inlineLink}
                  rel="noopener"
                >
                  CC BY 4.0
                </a>
                .
              </p>
              {days !== null && days >= 2 ? (
                <HomePurchaseSparkline historyDays={Math.min(days, 98)} readDate={ledger.readDate} readTime={ledger.readTime} />
              ) : null}
            </div>
          ) : (
            <p className={s.readAt}>
              <HomeLivenessNote linkClassName={s.statusLink} />
            </p>
          )}
        </section>

        {verdictSamples ? <HomeVerdictSamples samples={verdictSamples} s={s} /> : null}

        <section aria-labelledby="lp-entries" className={s.section}>
          <h2 id="lp-entries" className="sr-only">
            What vet402 helps you do
          </h2>
          <ul className={s.links}>
            {ENTRY_CARDS.map((card) => (
              <li key={card.href}>
                <TrackedLink href={card.href} event={card.event}>
                  <span className={s.linkName}>{card.title}</span>
                  <span className={s.linkTag}>{card.sentence}</span>
                  <span className={`${s.linkTag} ${s.linkCta}`}>
                    {card.linkLabel} →
                  </span>
                </TrackedLink>
              </li>
            ))}
          </ul>
        </section>

        <section className={s.section} aria-labelledby="lp-erc8004">
          <h2 id="lp-erc8004" className={s.h2}>
            ERC-8004 agents
          </h2>
          <p className={s.body}>
            ERC-8004 registers AI agents on chain. vet402 matches them to payTo addresses from its purchase ledger.{" "}
            <Link href="/erc-8004" className={s.inlineLink}>
              ERC-8004 reputation feedback from x402 payments
            </Link>
            .
          </p>
        </section>

        <section className={s.section} aria-labelledby="lp-use-vet402">
          <h2 id="lp-use-vet402" className={s.h2}>
            Use vet402
          </h2>
          <ul className={`${s.links} ${s.linksTwo}`}>
            {USE_VET402_CARDS.map((card) => (
              <li key={card.href}>
                <TrackedLink href={card.href} event={card.event} props={card.props}>
                  <span className={s.linkName}>{card.title}</span>
                  <span className={s.linkTag}>{card.sentence}</span>
                  <span className={`${s.linkTag} ${s.linkCta}`}>
                    {card.linkLabel} →
                  </span>
                </TrackedLink>
              </li>
            ))}
          </ul>
        </section>

        <section className={`${s.section} ${s.sectionLast}`} aria-labelledby="home-pricing">
          <h2 id="home-pricing" className={s.h2}>
            Pricing
          </h2>
          <p className={s.body}>
            Start free with {BILLING_PLANS.free.monthlyLimit.toLocaleString("en-US")} score lookups a month. Seller
            checks need no key.
          </p>
          <div className={s.sectionAction}>
            <Link href="/pricing" className={s.btn}>
              See pricing
            </Link>
          </div>
          <HomeIndexedSellers
            headingClassName={s.subh}
            bodyClassName={s.body}
            actionWrapClassName={s.sectionAction}
            btnClassName={s.btnQuiet}
          />
        </section>
      </main>

      <footer className={s.wrap}>
        <div className={s.foot}>
          {[FOOT_MAIN].map((links, row) => (
            <ul key={row} className={s.footLinks}>
              {links.map((f) =>
                f.href.startsWith("http") ? (
                  <li key={f.href}>
                    <OutboundAnchor href={f.href} rel="noopener">
                      {f.label}
                    </OutboundAnchor>
                  </li>
                ) : (
                  <li key={f.href}>
                    <Link href={f.href}>{f.label}</Link>
                  </li>
                ),
              )}
            </ul>
          ))}
          <p className={s.footNote}>
            vet402 is run by vet402 Inc. Figures on this page are measurements, shown with the time they were read.
          </p>
        </div>
      </footer>
    </div>
  );
}
