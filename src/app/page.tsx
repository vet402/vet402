import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { Inter } from "next/font/google";
import { fragmentMono, martianMono } from "./fonts";
import TrackView from "@/components/site/TrackView";
import TrackedLink from "@/components/site/TrackedLink";
import { HomeLivenessNote } from "@/components/site/StatusBanner";
import { BILLING_PLANS, isStripeConfigured, sellerChangeAlertsLimitFor } from "@/lib/billing/plans";
import { SITE_URL } from "@/lib/site-url";
import {
  HOME_CONNECT_BUTTON,
  HOME_EYEBROW,
  HOME_H1_LINES,
  HOME_H1_UNDERLINE,
  HOME_LEDE,
  HOME_OG_TITLE,
  HOME_TRY_JOB_BUTTON,
  HOME_TRY_LINE,
} from "@/lib/og/home-copy";
import { homeDescription } from "@/lib/observatory/public-settled-count";
import { ORG_ALTERNATE_NAME, organizationJsonLd, pageMetadata, publisherOrg } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { getObservatoryStatsCached } from "@/lib/observatory/cached-reads";
import { deliveredRates } from "@/lib/observatory/delivered-rates";
import { L1DeliveredRatesTable } from "@/components/observatory/L1DeliveredRatesTable";
import { homeLedgerOf } from "@/components/site/HomeLedger";
import { getHomeExampleCached, fmt } from "@/lib/observatory/home-example";
import { getHomeVerdictSamplesCached } from "@/lib/observatory/home-verdict-samples";
import { HomeGetStarted } from "@/components/site/home/HomeGetStarted";
import { HomeHeroStats, HomeLatestPurchaseCard } from "@/components/site/home/HomeLatestPurchaseCard";
import { HomeTryJobShell } from "@/components/site/home/HomeTryJobShell";
import { HomeVerdictSamples } from "@/components/site/home/HomeVerdictSamples";
import HomePurchaseSparkline from "@/components/site/home/HomePurchaseSparkline";
import { MetricGlossaryLink } from "@/components/observatory/MetricGlossaryLink";
import { isRecordsUnread, readDecoration, readRecord } from "@/lib/public/records-read";
import { PublicRecordsFailedPage } from "@/components/site/PublicRecordsFailedPage";
import { FIRST_SETTLED_AT as GLOSSARY_FIRST_SETTLED } from "@/lib/observatory/metrics-glossary";
import { l1PartitionSumsToSettled } from "@/lib/home/evidence-partition";
import {
  HOME_FAQ,
  HOME_NO_DOUBLE_PAY,
  HOME_PROTECT_BODY,
  HOME_PROTECT_HEADING,
  HOME_PROTECT_LABEL,
  HOME_PROTECT_LIMITS,
  HOME_PROTECT_PROOF,
  HOME_PROTECT_STEPS,
  HOME_ROADMAP_FOOTER,
  HOME_ROADMAP_LATER,
  HOME_ROADMAP_NEXT,
  HOME_SEARCH_WALLET_FAQ,
  HOME_WATCH_SELLERS,
} from "@/lib/home/lp-fold-copy";
import { operatorRunByLine } from "@/lib/operator";
import { FindFieldLink } from "@/components/site/home/FindFieldLink";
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
    { media: "(prefers-color-scheme: light)", color: "#fcfcfc" },
    { media: "(prefers-color-scheme: dark)", color: "#070707" },
  ],
};

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const FIRST_SETTLED_AT = GLOSSARY_FIRST_SETTLED;

const FOOT_MAIN = [
  { label: "Methodology", href: "/observatory/methodology" },
  { label: "State", href: "/observatory/state" },
  { label: "Docs", href: "/docs/api" },
  { label: "The memo", href: "/memo" },
  { label: "GitHub", href: "https://github.com/vet402/vet402" },
  { label: "Privacy", href: "/legal/privacy" },
] as const;

type HomeProps = { searchParams: Promise<Record<string, string | string[] | undefined>> };

function oneParam(v: string | string[] | undefined): string | null {
  const x = Array.isArray(v) ? v[0] : v;
  return typeof x === "string" && x.trim() ? x : null;
}

function daysBetween(fromIso: string, toIso: string): number | null {
  const a = Date.parse(fromIso);
  const b = Date.parse(toIso);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null;
  return Math.floor((b - a) / 86_400_000);
}

export default async function Home({ searchParams }: HomeProps) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const findQuery = oneParam((await searchParams).q);
  const statsRead = await readRecord(() => getObservatoryStatsCached());
  if (isRecordsUnread(statsRead)) {
    return <PublicRecordsFailedPage title={HOME_OG_TITLE} />;
  }
  const stats = statsRead;
  const [example, verdictSamples] = await Promise.all([
    readDecoration(() => getHomeExampleCached(), null),
    readDecoration(() => getHomeVerdictSamplesCached(), null),
  ]);
  const ledger = homeLedgerOf(stats);
  const readAt = stats?.readAt ?? null;
  const days = readAt ? daysBetween(FIRST_SETTLED_AT, readAt) : null;
  const inconclusiveSettled = stats?.l1.inconclusiveSettled ?? 0;
  const endpointsDelivered = stats && stats.l1.endpointsSettled > 0 ? stats.l1.endpointsSettled : null;
  const chainCount = ledger?.chains.length ?? 0;
  const partitionOk = stats ? l1PartitionSumsToSettled(stats.l1) : false;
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
  const description = await homeDescription();
  const organization = organizationJsonLd(
    "Independent verification of the x402 agent-payment economy. vet402 buys from x402 endpoints, re-reads each payment on-chain, records what came back, checks it against the seller's output declaration when there is one, and publishes the results.",
  );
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

  const latestCard =
    example?.receipt && readAt ? (
      <HomeLatestPurchaseCard example={example} readAt={readAt} s={s} />
    ) : null;

  return (
    <div className={`${inter.variable} ${martianMono.variable} ${fragmentMono.variable} ${s.lp}`}>
      <TrackView event="lp_view" withUtmSource />
      <div className={s.gridDecor} aria-hidden="true" />
      <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(organization) }} />
      <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(webSiteJsonLd) }} />
      <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(softwareApplicationJsonLd) }} />

      <main className={s.wrap}>
        <section aria-labelledby="lp-title" className={s.heroGrid}>
          <div className={s.heroText}>
            <p className={s.heroEyebrow}>{HOME_EYEBROW}</p>
            <h1 id="lp-title" className={s.heroTitle}>
              <span>
                <span className={s.heroUnderline}>{HOME_H1_UNDERLINE}</span>
                {HOME_H1_LINES[0].slice(HOME_H1_UNDERLINE.length)}
              </span>
              <br />
              {HOME_H1_LINES[1]}
            </h1>
            <p className={s.heroLede}>{HOME_LEDE}</p>
            <hr className={s.heroRule} />
            {ledger && readAt ? (
              <HomeHeroStats
                settled={ledger.settled}
                delivered={ledger.delivered}
                endpoints={endpointsDelivered}
                chains={chainCount}
                readAt={readAt}
                s={s}
              />
            ) : null}
            <div className={s.heroActions}>
              <TrackedLink href="/connect" event="home_cta" props={{ target: "connect_agent" }} className={s.btn}>
                {HOME_CONNECT_BUTTON}
              </TrackedLink>
              <FindFieldLink className={s.btnQuiet}>{HOME_TRY_JOB_BUTTON}</FindFieldLink>
            </div>
            <p className={s.heroFoot}>{HOME_TRY_LINE}</p>
          </div>

          <div id="lp-check" className={s.tryJobCol}>
            <HomeTryJobShell s={s} latestCard={latestCard} initialNeed={findQuery ?? ""} />
          </div>
        </section>

        <HomeGetStarted s={s} />

        <section aria-labelledby="lp-evidence-title" className={s.section}>
          <h2 id="lp-evidence-title" className={s.h2}>
            vet402 buys first. Your agent buys next.
          </h2>
          {ledger ? (
            <p className={s.body}>
              vet402 has paid {fmt(ledger.settled)} times with its own money. The counts below include delivered purchases and misses in the same window.
            </p>
          ) : null}
          {ledger && partitionOk ? (
            <div className={s.evidenceBoxes}>
              <div>
                <p className={s.evidenceBoxN}>{fmt(ledger.delivered)}</p>
                <p className={s.evidenceBoxL}>delivered</p>
              </div>
              <div>
                <p className={s.evidenceBoxN}>{fmt(stats!.l1.settledNotDelivered)}</p>
                <p className={s.evidenceBoxL}>not delivered</p>
              </div>
              <div>
                <p className={s.evidenceBoxN}>{fmt(stats!.l1.settledResultUnseen)}</p>
                <p className={s.evidenceBoxL}>result not seen</p>
              </div>
              <div>
                <p className={s.evidenceBoxN}>{fmt(inconclusiveSettled)}</p>
                <p className={s.evidenceBoxL}>answered with a request error (4xx) after payment</p>
              </div>
            </div>
          ) : partitionOk === false && ledger ? (
            <p className={s.body} role="status">
              Partition counts did not add up to settled on the last read. The four buckets are hidden until they match.
            </p>
          ) : null}
          {verdictSamples ? <HomeVerdictSamples samples={verdictSamples} s={s} /> : null}
          {l1Rates && stats ? (
            <L1DeliveredRatesTable delivered={stats.l1.delivered} rates={l1Rates} className={s.evidenceRates} />
          ) : null}
          {ledger && readAt ? (
            <details className={s.detailsBlock}>
              <summary>How this is counted</summary>
              <p className={s.readAt}>
                Delivered means a non-empty 2xx other than 202 Accepted. A 4xx is inconclusive, because it can come from the shape of
                vet402&apos;s own request.{" "}
                <MetricGlossaryLink id="l1-inconclusiveSettled" className={s.inlineLink}>
                  Settled, inconclusive (4xx)
                </MetricGlossaryLink>
                : {fmt(inconclusiveSettled)}.
                {" "}
                <Link href="/observatory/methodology" className={s.inlineLink}>
                  Methodology
                </Link>
                ,{" "}
                <a href="/api/v1/observatory/export.csv?days=365" className={s.inlineLink}>
                  CSV
                </a>
                ,{" "}
                <a href="https://creativecommons.org/licenses/by/4.0/" className={s.inlineLink} rel="noopener">
                  CC BY 4.0
                </a>
                .
              </p>
              {days !== null && days >= 2 ? (
                <HomePurchaseSparkline historyDays={Math.min(days, 98)} readDate={ledger.readDate} readTime={ledger.readTime} />
              ) : null}
            </details>
          ) : null}
        </section>

        <section id="home-pricing" aria-labelledby="home-pricing-title" className={s.section}>
          <h2 id="home-pricing-title" className={s.h2}>
            Start free
          </h2>
          <ul className={s.pricingTiers}>
            <li>
              <strong>Free $0</strong>: {BILLING_PLANS.free.monthlyLimit.toLocaleString("en-US")} keyed calls a month. Watch{" "}
              {sellerChangeAlertsLimitFor("free")} seller hosts.
            </li>
            <li>
              <strong>Pro $49 a month</strong>: {BILLING_PLANS.pro.monthlyLimit.toLocaleString("en-US")} keyed calls a month. Watch{" "}
              {sellerChangeAlertsLimitFor("pro")} seller hosts.
            </li>
            <li>
              <strong>Scale $199 a month</strong>: {BILLING_PLANS.scale.monthlyLimit.toLocaleString("en-US")} keyed calls a month. Watch{" "}
              {sellerChangeAlertsLimitFor("scale")} seller hosts.
            </li>
          </ul>
          <p className={s.sectionAction}>
            <Link href="/pricing" className={s.inlineLink}>
              See pricing
            </Link>
            . Sell an x402 API?{" "}
            <Link href="/sellers" className={s.inlineLink}>
              See your record
            </Link>
          </p>
        </section>

        <section className={`${s.section} ${s.sectionLast}`} aria-label="Developer details">
          <details className={s.detailsBlock}>
            <summary>Search that fits your wallet</summary>
            <p className={s.body}>{HOME_SEARCH_WALLET_FAQ}</p>
          </details>
          <details className={s.detailsBlock}>
            <summary>No double payment</summary>
            <p className={s.body}>{HOME_NO_DOUBLE_PAY}</p>
          </details>
          <details className={s.detailsBlock}>
            <summary>Watch your sellers</summary>
            <p className={s.body}>{HOME_WATCH_SELLERS}</p>
          </details>
          <details className={s.detailsBlock}>
            <summary>vet402 Protect</summary>
            <p className={s.body}>{HOME_PROTECT_LABEL}</p>
            <h3 className={s.h3}>{HOME_PROTECT_HEADING}</h3>
            <p className={s.body}>{HOME_PROTECT_BODY}</p>
            <p className={s.body}>{HOME_PROTECT_STEPS}</p>
            <p className={s.body}>{HOME_PROTECT_PROOF}</p>
            <p className={s.body}>{HOME_PROTECT_LIMITS}</p>
          </details>
          <details className={s.detailsBlock}>
            <summary>Roadmap</summary>
            <p className={s.body}>Next:</p>
            <ul className={s.body}>
              {HOME_ROADMAP_NEXT.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <p className={s.body}>Later:</p>
            <ul className={s.body}>
              {HOME_ROADMAP_LATER.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <p className={s.body}>{HOME_ROADMAP_FOOTER}</p>
          </details>
          <details className={s.detailsBlock}>
            <summary>Questions</summary>
            <dl className={s.faqList}>
              {HOME_FAQ.map((row) => (
                <div key={row.q} className={s.faqRow}>
                  <dt>{row.q}</dt>
                  <dd>{row.a}</dd>
                </div>
              ))}
            </dl>
          </details>
        </section>
      </main>

      <footer className={s.wrap}>
        <hr className={s.footRule} />
        <div className={s.foot}>
          <ul className={s.footLinks}>
            {FOOT_MAIN.map((f) => (
              <li key={f.href}>
                {f.href.startsWith("http") ? (
                  <a href={f.href} rel="noopener">
                    {f.label}
                  </a>
                ) : (
                  <Link href={f.href}>{f.label}</Link>
                )}
              </li>
            ))}
          </ul>
          <p className={s.footNote}>
            {operatorRunByLine()}Figures on this page are measurements, shown with the time they were read.{" "}
            <HomeLivenessNote linkClassName={s.statusLink} />
          </p>
        </div>
      </footer>
    </div>
  );
}