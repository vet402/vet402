import { RelyFacts } from "@/components/site/RelyFacts";
import type { Metadata, Viewport } from "next";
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
import { FindDelivered } from "@/components/site/home/FindDelivered";
import { FindFieldLink } from "@/components/site/home/FindFieldLink";
import { HOME_CHECK_BUTTON, HOME_FIND_BUTTON, HOME_H1, HOME_OG_TITLE } from "@/lib/og/home-copy";
import { homeDescription } from "@/lib/observatory/public-settled-count";
import { ORG_ALTERNATE_NAME, organizationJsonLd, pageMetadata, publisherOrg } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { getObservatoryStatsCached } from "@/lib/observatory/cached-reads";
import { deliveredRates } from "@/lib/observatory/delivered-rates";
import { L1DeliveredRatesTable } from "@/components/observatory/L1DeliveredRatesTable";
import { homeLedgerOf } from "@/components/site/HomeLedger";
import { CatalogUsabilityLine } from "@/components/observatory/CatalogUsabilityLine";
import { getHomeExampleCached, cardDeliveredLabel, fmt, sellerRecordParts, utc } from "@/lib/observatory/home-example";
import { getHomeVerdictSamplesCached } from "@/lib/observatory/home-verdict-samples";
import { PasteCheck } from "@/components/site/home/PasteCheck";
import { HomeVerdictSamples } from "@/components/site/home/HomeVerdictSamples";
import HomePurchaseSparkline from "@/components/site/home/HomePurchaseSparkline";
import { HomeIndexedSellers } from "@/components/site/home/HomeIndexedSellers";
import { MetricGlossaryLink } from "@/components/observatory/MetricGlossaryLink";
import { FIRST_SETTLED_AT as GLOSSARY_FIRST_SETTLED } from "@/lib/observatory/metrics-glossary";
import s from "./home.module.css";

export async function generateMetadata(): Promise<Metadata> {
  return pageMetadata({
    title: HOME_OG_TITLE,
    description: await homeDescription(),
    path: "/",
    perRouteOgImage: true,
    languages: {
      en: SITE_URL,
      ja: `${SITE_URL}/ja`,
      "x-default": SITE_URL,
    },
  });
}

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#090909" },
  ],
};

/* vet402 front page (2026-12-09 redesign): one question answered by one real receipt. World: DESIGN.md "Front page". */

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


const FOOT_MAIN = [
  { label: "Methodology", href: "/observatory/methodology" },
  { label: "State", href: "/observatory/state" },
  { label: "Docs", href: "/docs/api" },
  { label: "The memo", href: "/memo" },
  { label: "GitHub", href: "https://github.com/vet402/vet402" },
  // 2026-12-04: Privacy sits in the same row as GitHub.
  { label: "Privacy", href: "/legal/privacy" },
] as const;

type StampKind = "pass" | "unverified" | "fail";

/** The three checks on the receipt, from the real row (L1, L2) and the listing's latest decision (L0). */
function stampsOf(
  receipt: NonNullable<Awaited<ReturnType<typeof getHomeExampleCached>>>["receipt"],
  decision: NonNullable<Awaited<ReturnType<typeof getHomeExampleCached>>>["decision"] | null,
): { level: string; label: string; value: string; kind: StampKind }[] {
  const l0 = decision?.l0.status ?? null;
  const l2 = receipt.l2;
  return [
    {
      level: "L0",
      label: "402 answer is payable",
      value: l0 ? `${l0} · latest check` : "not read",
      kind: l0 === "pass" ? "pass" : l0 === "fail" ? "fail" : "unverified",
    },
    {
      level: "L1",
      label: "paid, settled, delivered",
      value: `${cardDeliveredLabel(receipt)}${receipt.httpStatus !== null ? ` · HTTP ${receipt.httpStatus}` : ""}`,
      kind: receipt.delivered ? "pass" : receipt.held ? "unverified" : "fail",
    },
    {
      level: "L2",
      label: "answer matches its declaration",
      value: l2 ? l2.replace(/_/g, " ") : "not checked",
      kind: l2 === "match" ? "pass" : l2 === "mismatch" ? "fail" : "unverified",
    },
  ];
}

function VerdictStamp({ kind }: { kind: StampKind }) {
  return (
    <svg className={s.stampMark} viewBox="0 0 24 24" width="28" height="28" aria-label={kind} role="img">
      {kind === "pass" ? <rect x="2" y="2" width="20" height="20" fill="currentColor" /> : null}
      {kind === "unverified" ? (
        <rect x="3" y="3" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="4 3" />
      ) : null}
      {kind === "fail" ? (
        <>
          <rect x="3" y="3" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" />
          <path d="M7 7l10 10M17 7L7 17" stroke="currentColor" strokeWidth="2" />
        </>
      ) : null}
    </svg>
  );
}

type HomeProps = { searchParams: Promise<Record<string, string | string[] | undefined>> };

function oneParam(v: string | string[] | undefined): string | null {
  const x = Array.isArray(v) ? v[0] : v;
  return typeof x === "string" && x.trim() ? x : null;
}

export default async function Home({ searchParams }: HomeProps) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const description = await homeDescription();
  const findQuery = oneParam((await searchParams).q);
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
    description,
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
        description: `${BILLING_PLANS.free.monthlyLimit.toLocaleString()} keyed calls / month`,
      },
      ...(isStripeConfigured()
        ? [
            {
              "@type": "Offer",
              name: BILLING_PLANS.pro.name,
              price: "49",
              priceCurrency: "USD",
              description: `${BILLING_PLANS.pro.monthlyLimit.toLocaleString()} keyed calls / month`,
            },
            {
              "@type": "Offer",
              name: BILLING_PLANS.scale.name,
              price: "199",
              priceCurrency: "USD",
              description: `${BILLING_PLANS.scale.monthlyLimit.toLocaleString()} keyed calls / month`,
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
        <section aria-labelledby="lp-title" className={s.qHero}>
          <div className={s.qText}>
            <h1 id="lp-title" className={s.qTitle}>
              {HOME_H1}
            </h1>
            <p className={`${s.qLede} ${s.lede}`}>{description}</p>
            <div className={s.qActions}>
              <FindFieldLink className={s.btn}>{HOME_FIND_BUTTON}</FindFieldLink>
              <a href="#lp-check" className={s.btnQuiet}>
                {HOME_CHECK_BUTTON}
              </a>
            </div>
            {ledger && readAt ? (
              <dl className={s.facts} aria-label="The public ledger in four counts">
                <div>
                  <dt>
                    <MetricGlossaryLink id="l1-settled" className={s.inlineLink} />
                  </dt>
                  <dd>{fmt(ledger.settled)}</dd>
                </div>
                <div>
                  <dt>
                    <MetricGlossaryLink id="l1-delivered" className={s.inlineLink} />
                  </dt>
                  <dd>{fmt(ledger.delivered)}</dd>
                </div>
                <div>
                  <dt>
                    <MetricGlossaryLink id="l1-settledNotDelivered" className={s.inlineLink}>
                      Settled, not delivered
                    </MetricGlossaryLink>
                  </dt>
                  <dd>{fmt(notDelivered)}</dd>
                </div>
                <div>
                  <dt>
                    <MetricGlossaryLink id="l1-settledResultUnseen" className={s.inlineLink}>
                      Settled, result not seen
                    </MetricGlossaryLink>
                  </dt>
                  <dd>{fmt(stats?.l1.settledResultUnseen ?? 0)}</dd>
                </div>
              </dl>
            ) : null}
          </div>

          {receipt ? (
            <div className={s.receiptStage}>
            <span className={s.receiptSheet} aria-hidden="true" />
            <span className={`${s.receiptSheet} ${s.receiptSheet2}`} aria-hidden="true" />
            <figure className={s.receipt} aria-labelledby="lp-record">
              <figcaption id="lp-record" className={s.receiptHead}>
                <span><span className={s.receiptBrand}>vet402 </span>receipt</span>
                <time dateTime={receipt.attemptedAt}>{utc(receipt.attemptedAt, false)} UTC</time>
              </figcaption>
              <dl className={s.receiptRows}>
                <div>
                  <dt>Seller</dt>
                  <dd className={s.mono}>
                    <span className={s.sellerHost}>{receipt.host}</span>
                    <span className={s.sellerUrl}>
                    {receipt.url.split(/(?<=[./])/).map((part, i) => (
                      <span key={i}>
                        {part}
                        <wbr />
                      </span>
                    ))}
                    </span>
                  </dd>
                </div>
                <div>
                  <dt>Paid</dt>
                  <dd className={s.mono}>
                    {receipt.amount} {receipt.asset} · {receipt.chain}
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
              </dl>
              <ol className={s.stamps} aria-label="What vet402 checked">
                {stampsOf(receipt, decision).map((st) => (
                  <li key={st.level} className={s.stamp}>
                    <VerdictStamp kind={st.kind} />
                    <span className={s.stampName}>
                      <b>{st.level}</b> {st.label}
                    </span>
                    <span className={s.stampValue}>{st.value}</span>
                  </li>
                ))}
              </ol>
              <p className={s.receiptFoot}>
                The latest delivered purchase from the{" "}
                <a href="/api/v1/observatory/export.csv?days=1">public export</a>, not a sample.
                {sellerLine ? (
                  <>
                    {" "}
                    {sellerLine.lead}
                    <span className={s.nowrap}>{sellerLine.days}</span>
                    {sellerLine.tail}
                  </>
                ) : null}
              </p>
            </figure>
            </div>
          ) : null}
        </section>

        <section id="lp-check" aria-labelledby="lp-check-title" className={s.section}>
          <h2 id="lp-check-title" className={s.h2}>
            Check a seller
          </h2>
          <p className={s.body}>Paste a URL to see the record. No key needed.</p>
          <PasteCheck cls={s} />
        </section>

        <FindDelivered q={findQuery} s={s} />

        {verdictSamples ? <HomeVerdictSamples samples={verdictSamples} s={s} /> : null}

        {/* 2026-12-09 オーナー「躊躇う必要がない理由もサイト上でユーザーが把握できるようにしておいて」 */}
        <section aria-labelledby="lp-rely" className={s.section}>
          <RelyFacts
            headingId="lp-rely"
            headingClassName={s.h2}
            listClassName={s.relyList}
            titleClassName={s.relyTitle}
            bodyClassName={s.relyBody}
            linkClassName={s.relyLink}
          />
        </section>

        <section aria-labelledby="lp-entries" className={s.section}>
          <h2 id="lp-entries" className={s.h2}>
            Before, while, after paying
          </h2>
          <ul className={s.moments}>
            {ENTRY_CARDS.map((card) => (
              <li key={card.href}>
                <TrackedLink href={card.href} event={card.event} className={s.moment}>
                  <span className={s.linkName}>{card.title}</span>
                  <span className={s.linkTag}>{card.sentence}</span>
                  <span className={`${s.linkTag} ${s.linkCta}`}>{card.linkLabel}</span>
                </TrackedLink>
              </li>
            ))}
          </ul>
          {ledger && readAt ? (
            <div className={`${s.heroFacts} ${s.liveData}`}>
              <p className={s.readAt}>
                <Link href="/observatory/methodology" className={s.inlineLink}>
                  Methodology
                </Link>
              </p>
              {l1Rates ? (
                <details className={s.liveRates}>
                  <summary>Delivery rates by denominator</summary>
                  <L1DeliveredRatesTable delivered={stats!.l1.delivered} rates={l1Rates} className="mt-4" />
                </details>
              ) : null}
              {stats?.catalogUsability ? (
                <CatalogUsabilityLine u={stats.catalogUsability} readDate={ledger.readDate} className={s.readAt} />
              ) : null}
              <p className={s.readAt}>
                Read from the{" "}
                <Link href="/observatory/state" className={s.inlineLink}>
                  public state page
                </Link>{" "}
                at{" "}
                <time dateTime={readAt}>
                  {ledger.readDate} {ledger.readTime} UTC
                </time>
. Delivered means a non-empty 2xx. A 4xx is inconclusive, because it can come from the shape of
                vet402&apos;s own request.{" "}
                <MetricGlossaryLink id="l1-inconclusiveSettled" className={s.inlineLink}>
                  Settled, inconclusive (4xx)
                </MetricGlossaryLink>
                : {fmt(inconclusiveSettled)}.
                {days !== null ? (
                  <>
                    {" "}
                    <MetricGlossaryLink id="days-running" className={s.inlineLink} />: {fmt(days)} since{" "}
                    {FIRST_SETTLED_AT.slice(0, 10)}.
                  </>
                ) : null}
                <HomeLivenessNote linkClassName={s.statusLink} />{" "}
                <a href="https://creativecommons.org/licenses/by/4.0/" className={s.inlineLink} rel="noopener">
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

        <section className={s.section} aria-label="Seller records">
          <HomeIndexedSellers
            headingClassName={s.h2}
            bodyClassName={s.body}
            actionWrapClassName={s.sectionAction}
            btnClassName={s.btnQuiet}
          />
        </section>

        <section className={`${s.section} ${s.sectionLast}`} aria-labelledby="home-pricing">
          <h2 id="home-pricing" className={s.h2}>
            Pricing
          </h2>
          <p className={s.body}>
            Start free with {BILLING_PLANS.free.monthlyLimit.toLocaleString("en-US")} keyed calls a month.{" "}
            <Link id="lp-erc8004" href="/erc-8004" className={s.inlineLink}>
              ERC-8004 reputation feedback from x402 payments
            </Link>
            .
          </p>
          <div className={s.sectionAction}>
            <Link href="/pricing" className={s.btn}>
              See pricing
            </Link>
            <TrackedLink href="/connect" event="home_cta" props={{ target: "connect_agent" }} className={s.btnQuiet}>
              Add to your agent
            </TrackedLink>
            <TrackedLink href="/docs/api#packages" event="home_cta" props={{ target: "record_badge" }} className={s.btnQuiet}>
              Add a record badge
            </TrackedLink>
          </div>

        </section>
      </main>

      <footer className={s.wrap}>
        <div className={s.foot}>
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

          <p className={s.forTypeRow}>
            <Link href="/x402/seller-reputation-api" className={s.forTypeLink}>
              x402 seller reputation API
            </Link>
            <span className={s.forTypeSep} aria-hidden="true">
              ·
            </span>
            <Link href="/x402/trust-score" className={s.forTypeLink}>
              x402 trust score
            </Link>
            <span className={s.forTypeSep} aria-hidden="true">
              ·
            </span>
            <Link href="/blog/do-x402-sellers-deliver-after-payment-2026-11" className={s.forTypeLink}>
              do x402 sellers deliver after payment
            </Link>
          </p>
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
