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
  HOME_COPY_PROMPT_BUTTON,
  HOME_H1_LINES,
  HOME_H1_UNDERLINE,
  HOME_LEDE,
  HOME_OG_TITLE,
  HOME_TRY_LINE,
} from "@/lib/og/home-copy";
import { homeDescription } from "@/lib/observatory/public-settled-count";
import { ORG_ALTERNATE_NAME, organizationJsonLd, pageMetadata, publisherOrg } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { getObservatoryStatsCached } from "@/lib/observatory/cached-reads";
import { homeLedgerOf } from "@/components/site/HomeLedger";
import { getHomeExampleCached, fmt, utc } from "@/lib/observatory/home-example";
import { getHomeVerdictSamplesCached } from "@/lib/observatory/home-verdict-samples";
import { HomeGetStarted } from "@/components/site/home/HomeGetStarted";
import { isPublicExplorerTxUrl } from "@/lib/observatory/chains";
import { isRecordsUnread, readDecoration, readRecord } from "@/lib/public/records-read";
import { PublicRecordsFailedPage } from "@/components/site/PublicRecordsFailedPage";
import { l1PartitionSumsToSettled } from "@/lib/home/evidence-partition";
import {
  HOME_FAQ,
  HOME_PROTECT_BODY,
  HOME_PROTECT_HEADING,
  HOME_PROTECT_LABEL,
  HOME_PROTECT_LIMITS,
  HOME_PROTECT_PROOF,
  HOME_PROTECT_STEPS,
  HOME_ROADMAP_FOOTER,
  HOME_ROADMAP_LATER,
  HOME_ROADMAP_NEXT,
} from "@/lib/home/lp-fold-copy";
import { operatorRunByLine } from "@/lib/operator";
import { AGENT_SETUP_PROMPT } from "@/lib/home/agent-prompt";
import { GET_STARTED_TABS } from "@/lib/home/get-started-snippets";
import { CopyPromptButton } from "@/components/site/home/CopyPromptButton";
import { verdictWhy } from "@/lib/home/verdict-why";
import { HomeTryJob } from "@/components/site/home/HomeTryJob";
import { VerdictPill } from "@/components/site/home/VerdictPill";
import s from "./home-lp.module.css";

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

const FOOT_GROUPS = [
  {
    title: "Product",
    links: [
      { label: "Check a seller", href: "/check" },
      { label: "Sellers", href: "/sellers" },
      { label: "Records", href: "/observatory" },
      { label: "Pricing", href: "/pricing" },
    ],
  },
  {
    title: "Build",
    links: [
      { label: "Docs", href: "/docs/api" },
      { label: "Agent developers", href: "/for/agent-developers" },
      { label: "Wallets", href: "/for/wallets" },
      { label: "Operators", href: "/for/operators" },
    ],
  },
  {
    title: "Learn",
    links: [
      { label: "Seller reputation API", href: "/x402/seller-reputation-api" },
      { label: "x402 trust score", href: "/x402/trust-score" },
      { label: "ERC-8004", href: "/erc-8004" },
      { label: "Do sellers deliver?", href: "/blog/do-x402-sellers-deliver-after-payment-2026-11" },
    ],
  },
  {
    title: "vet402",
    links: [
      { label: "Methodology", href: "/observatory/methodology" },
      { label: "State", href: "/observatory/state" },
      { label: "The memo", href: "/memo" },
      { label: "GitHub", href: "https://github.com/vet402/vet402" },
      { label: "Privacy", href: "/legal/privacy" },
    ],
  },
] as const;

type HomeProps = { searchParams: Promise<Record<string, string | string[] | undefined>> };

function oneParam(v: string | string[] | undefined): string | null {
  const x = Array.isArray(v) ? v[0] : v;
  return typeof x === "string" && x.trim() ? x : null;
}

const OUTCOMES = [
  { key: "delivered", label: "delivered" },
  { key: "notDelivered", label: "not delivered" },
  { key: "unseen", label: "result not seen" },
  { key: "requestError", label: "request error after payment" },
] as const;

const PLANS = [
  { id: "free", name: "Free", price: "$0" },
  { id: "pro", name: "Pro", price: "$49" },
  { id: "scale", name: "Scale", price: "$199" },
] as const;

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
  const endpointsDelivered = stats && stats.l1.endpointsDelivered > 0 ? stats.l1.endpointsDelivered : null;
  const chainCount = ledger?.chains.length ?? 0;
  const partitionOk = stats ? l1PartitionSumsToSettled(stats.l1) : false;
  const outcomes =
    stats && partitionOk && stats.l1.settled > 0
      ? {
          delivered: stats.l1.delivered,
          notDelivered: stats.l1.settledNotDelivered,
          unseen: stats.l1.settledResultUnseen,
          requestError: stats.l1.inconclusiveSettled,
        }
      : null;
  const receipt = example?.receipt ?? null;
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

  const latest = receipt ? (
    <div className={s.card}>
      <div className={s.cardTop}>
        <VerdictPill verdict="DELIVERED" s={s} />
        <span className={s.price}>
          {receipt.amount} <small>{receipt.asset}</small>
        </span>
      </div>
      <p className={s.seller}>
        {receipt.host}
        <span>{receipt.path === "/" ? "" : receipt.path}</span>
      </p>
      <p className={s.fact}>
        Latest vet402 purchase, on {receipt.chain}, <time dateTime={receipt.attemptedAt}>{utc(receipt.attemptedAt, false)} UTC</time>
      </p>
      {isPublicExplorerTxUrl(receipt.txUrl) ? (
        <p className={s.cardLinks}>
          <a href={receipt.txUrl} rel="noopener" target="_blank">
            See the payment
          </a>
        </p>
      ) : null}
    </div>
  ) : null;

  return (
    <div className={`${inter.variable} ${martianMono.variable} ${fragmentMono.variable} ${s.lp}`}>
      <TrackView event="lp_view" withUtmSource />
      <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(organization) }} />
      <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(webSiteJsonLd) }} />
      <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(softwareApplicationJsonLd) }} />

      <main>
        <section aria-labelledby="lp-title" className={`${s.wrap} ${s.hero}`}>
          <div className={s.heroText}>
            <h1 id="lp-title" className={s.h1}>
              <span className={s.h1Line}>
                <span className={s.mark}>{HOME_H1_UNDERLINE}</span>
                {HOME_H1_LINES[0].slice(HOME_H1_UNDERLINE.length)}{" "}
              </span>
              <span className={s.h1Line}>{HOME_H1_LINES[1]}</span>
            </h1>
            <p className={s.lede}>{HOME_LEDE}</p>
            <div className={s.actions}>
              <TrackedLink href="/connect" event="home_cta" props={{ target: "connect_agent" }} className={s.btn}>
                {HOME_CONNECT_BUTTON}
              </TrackedLink>
              <CopyPromptButton
                text={AGENT_SETUP_PROMPT}
                label={HOME_COPY_PROMPT_BUTTON}
                className={s.btnQuiet}
                fallbackClassName={s.manualCopy}
              />
            </div>
            {ledger && readAt ? (
              <dl className={s.stats}>
                <div>
                  <dt>real purchases</dt>
                  <dd>{fmt(ledger.settled)}</dd>
                </div>
                {endpointsDelivered !== null ? (
                  <div>
                    <dt>APIs delivered</dt>
                    <dd>{fmt(endpointsDelivered)}</dd>
                  </div>
                ) : null}
                <div>
                  <dt>chains</dt>
                  <dd>{fmt(chainCount)}</dd>
                </div>
              </dl>
            ) : null}
          </div>
          <div className={s.heroTry}>
            <HomeTryJob s={s} latest={latest} initialNeed={findQuery ?? ""} />
            <p className={s.tryNote}>{HOME_TRY_LINE}</p>
          </div>
        </section>

        <section id="lp-get-started" aria-labelledby="lp-get-started-title" className={s.band}>
          <div className={s.wrap}>
            <h2 id="lp-get-started-title" className={s.h2}>
              Find. Pay. Prove.
            </h2>
            <ol className={s.steps}>
              <li>
                <strong>Name a job.</strong> Get sellers that delivered.
              </li>
              <li>
                <strong>Set a limit.</strong> vet402 tools stop there.
              </li>
              <li>
                <strong>Check the payment.</strong> See who got the money.
              </li>
            </ol>
            <HomeGetStarted tabs={GET_STARTED_TABS} s={s} />
          </div>
        </section>

        <section aria-labelledby="lp-evidence-title" className={`${s.wrap} ${s.section}`}>
          <h2 id="lp-evidence-title" className={s.h2}>
            vet402 buys first. <span className={s.h2Break}>Your agent buys next.</span>
          </h2>
          {outcomes && ledger && readAt ? (
            <>
              <p className={s.sub}>{fmt(ledger.settled)} purchases with its own money, misses included.</p>
              <div className={s.bar} aria-hidden="true">
                {OUTCOMES.filter((o) => outcomes[o.key] > 0).map((o) => (
                  <span key={o.key} data-kind={o.key} style={{ flexGrow: outcomes[o.key] }} />
                ))}
              </div>
              <dl className={s.outcomes}>
                {OUTCOMES.map((o) => (
                  <div key={o.key} data-kind={o.key}>
                    <dt>{o.label}</dt>
                    <dd>{fmt(outcomes[o.key])}</dd>
                  </div>
                ))}
              </dl>
            </>
          ) : null}
          {verdictSamples && verdictSamples.rows.length > 0 ? (
            <ul className={s.verdicts} aria-label="One live record for each verdict">
              {verdictSamples.rows.map((row) => (
                <li key={row.recommendation}>
                  <VerdictPill verdict={row.recommendation} s={s} />
                  {/* API link: a plain anchor, so next/link never prefetches an /api/ path. */}
                  <a href={row.href} className={s.verdictSubject}>
                    {row.recommendation === "BLOCK" ? `Seller ${row.subjectLabel.slice(0, 10)}…` : row.subjectLabel.replace(/^https:\/\//, "")}
                  </a>
                  <span className={s.verdictCount}>
                    {verdictWhy(row)}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          {ledger && readAt ? (
            <details className={s.fold}>
              <summary>How this is counted</summary>
              <p>
                Since Aug 14, 2026. Read <time dateTime={readAt}>{utc(readAt, false)} UTC</time>. Delivered means a non-empty 2xx other than
                202 Accepted. A 4xx is inconclusive, because it can come from the shape of vet402&apos;s own request.
              </p>
              <p>
                <Link href="/observatory/methodology">Methodology</Link>
                <a href="/api/v1/observatory/export.csv?days=365">CSV</a>
                <a href="https://creativecommons.org/licenses/by/4.0/" rel="noopener">
                  CC BY 4.0
                </a>
              </p>
            </details>
          ) : null}
        </section>

        <section id="home-pricing" aria-labelledby="home-pricing-title" className={s.band}>
          <div className={s.wrap}>
            <h2 id="home-pricing-title" className={s.h2}>
              Start free.
            </h2>
            <ul className={s.plans}>
              {PLANS.map((p) => (
                <li key={p.id}>
                  <h3>{p.name}</h3>
                  <p className={s.planPrice}>
                    {p.price}
                    {p.id === "free" ? null : <small> a month</small>}
                  </p>
                  <p>{BILLING_PLANS[p.id].monthlyLimit.toLocaleString("en-US")} keyed calls a month</p>
                  <p>{sellerChangeAlertsLimitFor(p.id)} sellers watched</p>
                </li>
              ))}
            </ul>
            <p className={s.links}>
              <Link href="/pricing">See pricing</Link>
              <Link href="/sellers">Sell an API</Link>
            </p>
          </div>
        </section>

        <section className={`${s.wrap} ${s.section}`} aria-labelledby="lp-more-title">
          <h2 id="lp-more-title" className={s.h2}>
            Good to know
          </h2>
          {HOME_FAQ.map((row) => (
            <details key={row.q} className={s.fold}>
              <summary>{row.q}</summary>
              <p>{row.a}</p>
            </details>
          ))}
          <details className={s.fold}>
            <summary>vet402 Protect</summary>
            <p>{HOME_PROTECT_LABEL}</p>
            <h3>{HOME_PROTECT_HEADING}</h3>
            <p>{HOME_PROTECT_BODY}</p>
            <p>{HOME_PROTECT_STEPS}</p>
            <p>{HOME_PROTECT_PROOF}</p>
            <p>{HOME_PROTECT_LIMITS}</p>
          </details>
          <details className={s.fold}>
            <summary>Roadmap</summary>
            <p>Next</p>
            <ul>
              {HOME_ROADMAP_NEXT.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <p>Later</p>
            <ul>
              {HOME_ROADMAP_LATER.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <p>{HOME_ROADMAP_FOOTER}</p>
          </details>
        </section>
      </main>

      <footer className={`${s.wrap} ${s.footer}`}>
        <div>
          <nav aria-label="Footer" className={s.footGroups}>
            {FOOT_GROUPS.map((g) => (
              <div key={g.title}>
                <h2 className={s.footTitle}>{g.title}</h2>
                <ul className={s.footLinks}>
                  {g.links.map((f) => (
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
              </div>
            ))}
          </nav>
          <p className={s.footNote}>
            {operatorRunByLine()}Figures on this page are measurements, shown with the time they were read.{" "}
            <HomeLivenessNote />
          </p>
        </div>
      </footer>
    </div>
  );
}