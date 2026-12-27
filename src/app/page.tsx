import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { Geist, JetBrains_Mono } from "next/font/google";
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
  HOME_LEDE_LINES,
  HOME_OG_TITLE,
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
  HOME_PROTECT_BODY,
  HOME_PROTECT_LABEL,
  HOME_PROTECT_LIMITS,
  HOME_PROTECT_PROOF,
  HOME_PROTECT_STEPS,
  HOME_ROADMAP_FOOTER,
  HOME_ROADMAP_LATER,
  HOME_ROADMAP_NEXT,
} from "@/lib/home/lp-fold-copy";
import {
  LP_BOUNDARIES,
  LP_CODE_NOTES,
  LP_FAQ,
  LP_PACKAGES,
  LP_PLUGINS,
  LP_SCOPE,
  LP_STAGES,
  LP_STAGES_TITLE,
  LP_STEPS,
  LP_TRUST,
} from "@/lib/home/lp-copy";
import { LpHeader } from "@/components/site/home/LpHeader";
import { HomeSamples } from "@/components/site/home/HomeSamples";
import { HomeDeveloper } from "@/components/site/home/HomeDeveloper";
import { AGENT_SETUP_PROMPT } from "@/lib/home/agent-prompt";
import { GET_STARTED_TABS } from "@/lib/home/get-started-snippets";
import { CopyPromptButton } from "@/components/site/home/CopyPromptButton";
import { KEYLESS_DAILY_FREE_LIMIT, overagePriceUsdcLabel } from "@/lib/keyless-daily/config";
import { HomeTryJob } from "@/components/site/home/HomeTryJob";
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

const sans = Geist({ subsets: ["latin"], variable: "--font-lp-sans", display: "swap" });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-lp-mono", display: "swap" });

const FOOT_LINKS = [
  { label: "Connect", href: "/connect" },
  { label: "How verdicts work", href: "/how-verdicts-work" },
  { label: "Integrity", href: "/integrity" },
  { label: "Trust", href: "/trust" },
  { label: "Reliability", href: "/reliability" },
  { label: "Paying wallets", href: "/wallets" },
  { label: "Updates", href: "/updates" },
  { label: "Privacy", href: "/legal/privacy" },
] as const;
const FOOT_SELLERS = [
  { label: "Sell an API", href: "/sellers" },
  { label: "Seller plans", href: "/sellers/plan" },
  { label: "Seller disputes", href: "/x402/seller-disputes" },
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
  { key: "requestError", label: "inconclusive" },
] as const;

const PLAN_IDS = ["free", "pro", "scale"] as const;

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
  const endpointsDelivered = stats ? stats.l1.endpointsDelivered : null;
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
        price: String(BILLING_PLANS.free.monthlyUsd),
        priceCurrency: "USD",
        description: `${BILLING_PLANS.free.monthlyLimit.toLocaleString()} keyed calls / month`,
      },
      ...(isStripeConfigured()
        ? [
            {
              "@type": "Offer",
              name: BILLING_PLANS.pro.name,
              price: String(BILLING_PLANS.pro.monthlyUsd),
              priceCurrency: "USD",
              description: `${BILLING_PLANS.pro.monthlyLimit.toLocaleString()} keyed calls / month`,
            },
            {
              "@type": "Offer",
              name: BILLING_PLANS.scale.name,
              price: String(BILLING_PLANS.scale.monthlyUsd),
              priceCurrency: "USD",
              description: `${BILLING_PLANS.scale.monthlyLimit.toLocaleString()} keyed calls / month`,
            },
          ]
        : []),
    ],
  };

  const latest = receipt?.delivered
    ? {
        host: receipt.host,
        path: receipt.path,
        amount: receipt.amount,
        asset: receipt.asset,
        caption: `Latest vet402 purchase, on ${receipt.chain}, ${utc(receipt.attemptedAt, false)} UTC`,
        txUrl: isPublicExplorerTxUrl(receipt.txUrl) ? receipt.txUrl : null,
      }
    : null;
  const read = readAt ? `${utc(readAt, false)} UTC` : null;
  const numbers = outcomes && ledger && endpointsDelivered !== null ? { paid: fmt(ledger.settled), delivered: fmt(outcomes.delivered), apis: fmt(endpointsDelivered), chains: fmt(chainCount) } : null;
  const rate = outcomes && ledger ? `${((outcomes.delivered / ledger.settled) * 100).toFixed(1)}%` : null;
  const flow = numbers
    ? [
        { title: "vet402 pays", text: `${numbers.paid} purchases with vet402's own money` },
        { title: "Content delivered", text: `${numbers.delivered} purchases returned content` },
        { title: "APIs recorded", text: `${numbers.apis} APIs delivered; purchases recorded on ${numbers.chains} chains` },
        { title: "Your agent finds", text: "Search returns APIs that delivered within your limit." },
      ]
    : [];

  return (
    <div className={`${sans.variable} ${mono.variable} ${s.lp}`}>
      <TrackView event="lp_view" withUtmSource />
      <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(organization) }} />
      <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(webSiteJsonLd) }} />
      <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(softwareApplicationJsonLd) }} />
      <div className={s.backdrop} aria-hidden="true">
        <svg width="100%" height="560" viewBox="0 0 1280 560" preserveAspectRatio="none">
          {[80, 145, 225, 325, 445].map((y) => (
            <line key={y} x1="0" y1={y} x2="1280" y2={y} />
          ))}
          {[-420, -220, -60, 100, 260, 420, 640, 860, 1020, 1180, 1340, 1500, 1700].map((x) => (
            <line key={x} x1="640" y1="-120" x2={x} y2="560" />
          ))}
        </svg>
      </div>
      <div className={s.wrap}>
        <LpHeader s={s} />
        <main>
          <section aria-labelledby="lp-title" className={s.hero}>
            <div className={s.heroText}>
              <h1 id="lp-title" className={s.h1}>
                <span className={s.h1Line}>
                  <span className={s.mark}>{HOME_H1_UNDERLINE}</span>
                  {HOME_H1_LINES[0].slice(HOME_H1_UNDERLINE.length)}{" "}
                </span>
                <span className={s.h1Line}>{HOME_H1_LINES[1]}</span>
              </h1>
              <p className={s.lede}>
                {HOME_LEDE_LINES[0]} <span className={s.ledeLine}>{HOME_LEDE_LINES[1]}</span>
              </p>
              {numbers ? (
                <>
                  <dl className={s.stats}>
                    <div>
                      <dt>real purchases</dt>
                      <dd>{numbers.paid}</dd>
                    </div>
                    <div>
                      <dt>APIs delivered</dt>
                      <dd>{numbers.apis}</dd>
                    </div>
                    <div>
                      <dt>chains recorded</dt>
                      <dd>{numbers.chains}</dd>
                    </div>
                  </dl>
                  <p className={s.meta}>
                    Bought by vet402 since Aug 14, 2026. Read {read}. <a href={`${SITE_URL}/api/v1/observatory/state`}>Public record</a> · CC BY 4.0
                  </p>
                </>
              ) : (
                <p className={`${s.stats} ${s.meta}`}>Data unavailable</p>
              )}
              <div className={s.actions}>
                <TrackedLink href="/connect" event="home_cta" props={{ target: "connect_agent" }} className={s.btn}>
                  {HOME_CONNECT_BUTTON}
                </TrackedLink>
                <CopyPromptButton text={AGENT_SETUP_PROMPT} label={HOME_COPY_PROMPT_BUTTON} className={s.btnQuiet} fallbackClassName={s.manualCopy} />
              </div>
            </div>
            <HomeTryJob s={s} latest={latest} initialNeed={findQuery ?? ""} />
          </section>

          <section id="lp-get-started" aria-labelledby="lp-get-started-title" className={`${s.panel} ${s.block}`}>
            <h2 id="lp-get-started-title" className={s.h2}>
              {LP_STAGES_TITLE}
            </h2>
            <div className={s.table} role="table" aria-labelledby="lp-get-started-title">
              <div role="row" className={s.tableHead}>
                <span role="columnheader">Stage</span>
                <span role="columnheader">On your own</span>
                <span role="columnheader">With vet402</span>
              </div>
              {LP_STAGES.map((row) => (
                <div role="row" key={row.stage}>
                  <span role="cell">{row.stage}</span>
                  <span role="cell" data-label="On your own">
                    {row.own}
                  </span>
                  <span role="cell" data-label="With vet402">
                    {row.vet}
                  </span>
                </div>
              ))}
            </div>
            <div className={s.scope}>
              {LP_SCOPE.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
            <div className={s.connect} id="lp-connect">
              <div>
                <h3 className={s.h3}>Connect your agent</h3>
                <ol className={s.steps}>
                  {LP_STEPS.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ol>
                <div className={s.scope}>
                  {LP_CODE_NOTES.map((line) => (
                    <p key={line}>{line}</p>
                  ))}
                </div>
              </div>
              <HomeGetStarted tabs={GET_STARTED_TABS} s={s} />
            </div>
          </section>

          <section id="lp-evidence" aria-labelledby="lp-evidence-title" className={s.proof}>
            <h2 id="lp-evidence-title" className={s.h2}>
              vet402 buys first. <span className={s.h2Break}>Your agent buys next.</span>
            </h2>
            <p className={s.sub}>Every vet402 purchase is public, including those that did not deliver.</p>
            {numbers && outcomes ? (
              <>
                <dl className={s.kpis}>
                  {[
                    [numbers.paid, "paid purchases"],
                    [numbers.delivered, "delivered purchases"],
                    [numbers.apis, "APIs delivered"],
                    [numbers.chains, "chains recorded"],
                  ].map(([value, label]) => (
                    <div key={label} className={s.tile}>
                      <dt>{label}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
                </dl>
                <ol className={`${s.tile} ${s.flow}`}>
                  {flow.map((f) => (
                    <li key={f.title}>
                      <strong>{f.title}</strong>
                      <span>{f.text}</span>
                    </li>
                  ))}
                </ol>
              </>
            ) : (
              <p className={s.tile}>Data unavailable</p>
            )}
            <div className={s.pair}>
              <div className={s.tile}>
                <h3 className={s.h3}>From the public record</h3>
                <p className={s.small}>Select a row to check it above.</p>
                <HomeSamples rows={verdictSamples?.rows ?? []} s={s} />
              </div>
              <div className={s.tile}>
                {outcomes ? (
                  <>
                    <h3 className={s.h3}>{rate} of paid purchases delivered content</h3>
                    <div className={s.meter} aria-hidden="true">
                      {OUTCOMES.map((o) => (
                        <span key={o.key} data-kind={o.key} style={{ flexGrow: outcomes[o.key] }} />
                      ))}
                    </div>
                    <dl className={s.legend}>
                      {OUTCOMES.map((o) => (
                        <div key={o.key} data-kind={o.key}>
                          <dt>{o.label}</dt>
                          <dd>{fmt(outcomes[o.key])}</dd>
                        </div>
                      ))}
                    </dl>
                  </>
                ) : (
                  <p>Data unavailable</p>
                )}
                <div className={s.trust}>
                  {LP_TRUST.map((line) => (
                    <p key={line}>{line}</p>
                  ))}
                </div>
              </div>
            </div>
            <div className={s.tile}>
              <h3 className={s.h3}>What vet402 does not do</h3>
              <ul className={s.bounds}>
                {LP_BOUNDARIES.map((b) => (
                  <li key={b.title}>
                    <strong>{b.title}</strong>
                    <span>{b.text}</span>
                  </li>
                ))}
              </ul>
            </div>
            <details className={`${s.tile} ${s.fold}`}>
              <summary>How this is counted</summary>
              <p>Since Aug 14, 2026. {read ? `Read ${read}. ` : ""}Counts cover purchases paid by vet402.</p>
              <p>Delivered means content came back. vet402 also checks delivery for 202 Accepted responses and files such as images.</p>
              <p>A 4xx after payment is inconclusive, because it can come from the shape of vet402&apos;s own request.</p>
              <p>
                Delivery rate = delivered purchases / all paid purchases.
                {numbers ? ` Records cover ${numbers.chains} chains; payment tools do not pay on every chain.` : ""}
              </p>
              <p className={s.links}>
                <Link href="/how-verdicts-work">Methodology</Link>
                <Link href="/integrity">Integrity</Link>
                <Link href="/wallets">Paying wallets</Link>
                <a href="/api/v1/observatory/export.csv?days=365">CSV (CC BY 4.0)</a>
              </p>
            </details>
          </section>

          <section id="home-pricing" aria-labelledby="home-pricing-title" className={s.proof}>
            <h2 id="home-pricing-title" className={s.h2}>
              Start free.
            </h2>
            <p className={s.sub}>
              Check URLs without a key, up to {KEYLESS_DAILY_FREE_LIMIT} times a day. Beyond that, pay {overagePriceUsdcLabel()} USDC per call on Base.
            </p>
            <ul className={s.plans}>
              {PLAN_IDS.map((id) => (
                <li key={id} className={s.panel}>
                  <h3 className={s.h3}>{BILLING_PLANS[id].name}</h3>
                  <p className={s.planPrice}>
                    ${BILLING_PLANS[id].monthlyUsd}
                    {id === "free" ? null : <small> a month</small>}
                  </p>
                  <p>{BILLING_PLANS[id].monthlyLimit.toLocaleString("en-US")} keyed calls a month</p>
                  <p>{sellerChangeAlertsLimitFor(id)} sellers watched</p>
                  {id === "pro" ? <p>Pay by card, or with USDC for 30 days without auto-renewal.</p> : null}
                </li>
              ))}
            </ul>
            <div className={s.scope}>
              <p>Watched sellers: get an email when a payee or a verdict changes.</p>
              <p>Move to Pro or Scale when you need more keyed calls or more watched sellers.</p>
              <p>API purchases are paid separately, from your own wallet to the seller.</p>
            </div>
            <p className={s.actions}>
              <Link href="/pricing" className={s.btnQuiet}>
                See pricing
              </Link>
              <Link href="/sellers" className={s.btnQuiet}>
                Sell an API
              </Link>
            </p>
          </section>

          <HomeDeveloper s={s}>
            <details className={s.fold}>
              <summary>Good to know</summary>
              {LP_FAQ.map((row) => (
                <div key={row.q} className={s.qa}>
                  <h3>{row.q}</h3>
                  <p>{row.a}</p>
                </div>
              ))}
              <details className={s.fold}>
                <summary>vet402 Protect</summary>
                <p>{HOME_PROTECT_LABEL}</p>
                <p>{HOME_PROTECT_BODY}</p>
                <p>{HOME_PROTECT_STEPS}</p>
                <p>{HOME_PROTECT_PROOF}</p>
                <p>{HOME_PROTECT_LIMITS}</p>
              </details>
            </details>
            <details className={s.fold}>
              <summary>Roadmap</summary>
              <h3>Next</h3>
              <ul>
                {HOME_ROADMAP_NEXT.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              <h3>Later</h3>
              <ul>
                {HOME_ROADMAP_LATER.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              <p>{HOME_ROADMAP_FOOTER}</p>
            </details>
            <details className={s.fold}>
              <summary>Integrations</summary>
              <p>{LP_PLUGINS}</p>
              <p>{LP_PACKAGES}</p>
              <p className={s.links}>
                <Link href="/for/agent-developers">Agent developers</Link>
                <Link href="/for/wallets">Wallets</Link>
                <Link href="/for/operators">Operators</Link>
                <Link href="/connect">Connect</Link>
                <Link href="/updates">Updates</Link>
              </p>
            </details>
          </HomeDeveloper>
        </main>

        <footer className={s.footer}>
          <div>
            <p>vet402 — All-in-one API buying for AI agents</p>
            <p>© 2026 vet402</p>
            <HomeLivenessNote />
          </div>
          <div>
            <nav aria-label="Footer" className={s.links}>
              {FOOT_LINKS.map((f) => (
                <Link key={f.href} href={f.href}>
                  {f.label}
                </Link>
              ))}
            </nav>
            <nav aria-label="Sellers" className={s.links}>
              {FOOT_SELLERS.map((f) => (
                <Link key={f.href} href={f.href}>
                  {f.label}
                </Link>
              ))}
            </nav>
            <p>Paid seller plans do not change verdicts.</p>
          </div>
        </footer>
      </div>
    </div>
  );
}
