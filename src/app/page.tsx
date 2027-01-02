import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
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
  HOME_LEDE,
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
import { withReadBatching } from "@/lib/db/read-batch";
import { readDecoration } from "@/lib/public/records-read";
import { l1PartitionSumsToSettled } from "@/lib/home/evidence-partition";
import {
  HOME_PROTECT_BODY,
  HOME_PROTECT_LABEL,
  HOME_PROTECT_LIMITS,
  HOME_PROTECT_PROOF,
  HOME_PROTECT_PROOF_TX,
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
  LP_STAGES_TITLE,
  LP_STEPS,
  LP_TRUST,
} from "@/lib/home/lp-copy";
import { LpHeader } from "@/components/site/home/LpHeader";
import { HomeStages } from "@/components/site/home/HomeStages";
import { HomeSamples } from "@/components/site/home/HomeSamples";
import { HomeDeveloper } from "@/components/site/home/HomeDeveloper";
import { AGENT_SETUP_PROMPT } from "@/lib/home/agent-prompt";
import { GET_STARTED_TABS } from "@/lib/home/get-started-snippets";
import { CopyPromptButton } from "@/components/site/home/CopyPromptButton";
import { KEYLESS_DAILY_CHECK_LIMIT_LABEL, KEYLESS_DAILY_MCP_LIMIT, keylessDailyEnabled, overagePriceUsdcLabel } from "@/lib/keyless-daily/config";
import { paidCheckRails } from "@/lib/paid-check/config";
import { HomeTryJob } from "@/components/site/home/HomeTryJob";
import { getHomeJobsCached } from "@/lib/observatory/home-jobs";
import { getHomeFirstAnswerCached, HOME_FIRST_JOB, HOME_FIRST_MAX_USD } from "@/lib/observatory/home-first-answer";
import { cleanHomeAddress, typedNeed } from "@/lib/home/typed-url";
import { paidChangeNotifyEnabled } from "@/lib/observatory/paid-change-notify";
import { formatPct1 } from "@/lib/util/pct";
import { operatorRunByLine } from "@/lib/operator";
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

// 2026-12-30: the five answer pages had no link from the home page. They took the places of Connect, How verdicts work,
// Integrity, Paying wallets and Updates, which this page links elsewhere, so the footer keeps its 12 links.
const FOOT_LINKS = [
  { label: "Check an x402 API", href: "/x402/check-a-seller" },
  { label: "Is an x402 API legit?", href: "/blog/how-to-check-an-x402-api-before-paying" },
  { label: "Which x402 APIs work?", href: "/blog/which-x402-apis-actually-work" },
  { label: "x402 paid, no response", href: "/blog/x402-paid-but-no-response" },
  { label: "402 after payment", href: "/errors/x402-keeps-returning-402-after-payment" },
  { label: "Decisions", href: "/decisions" },
  { label: "Trust", href: "/trust" },
  { label: "Reliability", href: "/reliability" },
  { label: "Records", href: "/observatory" },
  { label: "Docs", href: "/docs/api" },
  { label: "Blog", href: "/blog" },
  { label: "Who uses vet402", href: "/integrations" },
] as const;
/** What a reader has to be able to find before paying: who runs this, on what terms, and how to reach them. */
const FOOT_LEGAL = [
  { label: "Sign in", href: "/dashboard/login" },
  { label: "About", href: "/about" },
  { label: "Terms", href: "/legal/terms" },
  { label: "Privacy", href: "/legal/privacy" },
  { label: "Commercial disclosure", href: "/legal/notice#commercial-transactions" },
  { label: "Relationships", href: "/legal/notice#relationships" },
  { label: "Contact", href: "/legal/notice#contact" },
  { label: "Corrections", href: "/corrections" },
] as const;
const FOOT_SELLERS = [
  { label: "Sell an API", href: "/sellers" },
  { label: "Seller plans", href: "/sellers/plan" },
  { label: "Seller disputes", href: "/x402/seller-disputes" },
] as const;

const LEARN_LINKS = [
  { label: "What is x402?", href: "/x402" },
  { label: "Check a seller", href: "/check" },
  { label: "Methodology", href: "/observatory/methodology" },
  { label: "Seller reputation API", href: "/x402/seller-reputation-api" },
  { label: "x402 trust score", href: "/x402/trust-score" },
  { label: "ERC-8004", href: "/erc-8004" },
  { label: "Do sellers deliver?", href: "/blog/do-x402-sellers-deliver-after-payment-2026-11" },
  { label: "The memo", href: "/memo" },
] as const;

type HomeProps = { searchParams: Promise<Record<string, string | string[] | undefined>> };

function oneParam(v: string | string[] | undefined): string | null {
  const x = Array.isArray(v) ? v[0] : v;
  return typeof x === "string" && x.trim() ? x.slice(0, 2048) : null;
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
  const params = await searchParams;
  // A key in the address must not travel on in links or in the referrer.
  const cleaned = cleanHomeAddress(params);
  if (cleaned) redirect(cleaned);
  const findQuery = oneParam(params.q) ?? "";
  // The page stays up when the record cannot be read. Every number on it then says so.
  const stats = await readDecoration(() => getObservatoryStatsCached(), null);
  const [example, verdictSamples, firstAnswer, jobs] = await withReadBatching(() =>
    Promise.all([
      readDecoration(() => getHomeExampleCached(), null),
      readDecoration(() => getHomeVerdictSamplesCached(), null),
      readDecoration(() => getHomeFirstAnswerCached(), null),
      readDecoration(() => getHomeJobsCached(), []),
    ]),
  );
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
    "vet402 buys from x402 endpoints, re-reads each payment on-chain, records what came back, checks it against the seller's output declaration when there is one, and publishes the results.",
  );
  const webSiteJsonLd = {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: "vet402",
    alternateName: ORG_ALTERNATE_NAME,
    url: SITE_URL,
    description: `${HOME_LEDE} Independent verification of x402 payments for AI agents.`,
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

  const first = firstAnswer
    ? {
        shown: { url: firstAnswer.url, priceUsd: firstAnswer.priceUsd, check: firstAnswer.check, method: "GET", maxUsd: HOME_FIRST_MAX_USD },
        job: HOME_FIRST_JOB,
        caption: `Search: ${HOME_FIRST_JOB}, up to $${HOME_FIRST_MAX_USD}. Read ${utc(firstAnswer.readAt, false)} UTC.`,
      }
    : null;
  const latest = receipt?.delivered
    ? {
        host: receipt.host,
        path: receipt.path,
        amount: receipt.amount,
        asset: receipt.asset,
        caption: `Latest delivered vet402 purchase, on ${receipt.chain}, ${utc(receipt.attemptedAt, false)} UTC`,
        txUrl: isPublicExplorerTxUrl(receipt.txUrl) ? receipt.txUrl : null,
      }
    : null;
  const read = readAt ? `${utc(readAt, false)} UTC` : null;
  const numbers = outcomes && ledger && endpointsDelivered !== null ? { paid: fmt(ledger.settled), delivered: fmt(outcomes.delivered), apis: fmt(endpointsDelivered), chains: fmt(chainCount) } : null;
  const rate = outcomes && ledger ? formatPct1(outcomes.delivered, ledger.settled) : null;
  const flow = numbers
    ? [
        { title: "vet402 pays", text: `${numbers.paid} purchases with vet402's own money` },
        { title: "Content delivered", text: `${numbers.delivered} purchases returned content` },
        { title: "APIs recorded", text: `${numbers.apis} APIs delivered. Purchases recorded on ${numbers.chains} chains` },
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
                    Bought by vet402 since Aug 14, 2026. Read {readAt ? <time dateTime={readAt}>{read}</time> : null}.{" "}
                    <a href={`${SITE_URL}/api/v1/observatory/state`} className={s.bodyLink}>
                      Public record
                    </a>{" "}
                    ·{" "}
                    <a href="https://creativecommons.org/licenses/by/4.0/" rel="noopener" className={s.bodyLink}>
                      CC BY 4.0
                    </a>
                  </p>
                </>
              ) : (
                <p className={`${s.stats} ${s.meta}`}>Data unavailable</p>
              )}
              <div className={s.actions}>
                <TrackedLink href="#lp-connect" event="home_cta" props={{ target: "connect_agent" }} className={s.btn}>
                  {HOME_CONNECT_BUTTON}
                </TrackedLink>
                <CopyPromptButton text={AGENT_SETUP_PROMPT} label={HOME_COPY_PROMPT_BUTTON} className={s.btnQuiet} fallbackClassName={s.manualCopy} />
              </div>
            </div>
            <noscript>
              <p className={s.sub}>
                Search, checks, sample rows, tabs, and copy buttons need JavaScript. <a href="/connect">Connect</a> and <a href="/docs">Docs</a> work without it.
              </p>
            </noscript>
            <HomeTryJob s={s} first={first} latest={latest} jobs={jobs} initialNeed={typedNeed(findQuery)} />
          </section>

          <section id="lp-get-started" aria-labelledby="lp-get-started-title" className={`${s.panel} ${s.block}`}>
            <h2 id="lp-get-started-title" className={s.h2}>
              {LP_STAGES_TITLE}
            </h2>
            <HomeStages s={s} labelledBy="lp-get-started-title" />
            <p className={s.scope}>{LP_SCOPE}</p>
            <div className={s.connect} id="lp-connect">
              <div>
                <h3 className={s.h3}>Connect your agent</h3>
                <ol className={s.steps}>
                  {LP_STEPS.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ol>
                <div className={s.connectMore}>
                  <CopyPromptButton text={AGENT_SETUP_PROMPT} label="Copy setup prompt" className={s.btnQuiet} fallbackClassName={s.manualCopy} />
                  <Link href="/docs/wallet">Wallet setup guide</Link>
                  <Link href="/connect">Python, Express, and more ways</Link>
                </div>
                <p className={s.small}>Plugins that check before your agent pays:</p>
                <p className={s.links}>
                  {LP_PLUGINS.map((p) => (
                    <a key={p.repo} href={`https://github.com/vet402/${p.repo}`}>
                      {p.name}
                    </a>
                  ))}
                </p>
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
            <p className={s.sub}>Every vet402 purchase goes public, including those that did not deliver.</p>
            {numbers && outcomes ? (
                <ol className={`${s.tile} ${s.flow}`}>
                  {flow.map((f) => (
                    <li key={f.title}>
                      <strong>{f.title}</strong>
                      <span>{f.text}</span>
                    </li>
                  ))}
                </ol>
            ) : (
              <p className={s.tile}>Data unavailable</p>
            )}
            <div className={s.pair}>
              <div className={s.tile}>
                <h3 className={s.h3}>From the public record</h3>
                <p className={s.small}>
                  {verdictSamples?.rows.length ? `Select a row to check it above. Read ${utc(verdictSamples.readAt, false)} UTC.` : "Data unavailable"}
                </p>
                <HomeSamples rows={verdictSamples?.rows ?? []} s={s} />
              </div>
              <div className={s.tile}>
                {outcomes ? (
                  <>
                    <h3 className={s.h3}>{rate} of paid purchases returned content</h3>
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
              <p>
                Delivered means a non-empty 2xx other than 202 Accepted, or a 202 Accepted whose result vet402 later fetched and found complete, with more than status words. A 4xx is inconclusive, because it can come from the shape of vet402&apos;s own
                request.
              </p>
              <p>
                This share = delivered purchases / all paid purchases. Methodology explains three other shares. Each leaves out purchases whose result was not seen.
                {numbers ? ` Records cover ${numbers.chains} chains. Payment tools do not pay on every chain.` : ""}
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
              {keylessDailyEnabled()
                ? `Check URLs without a key, up to ${KEYLESS_DAILY_CHECK_LIMIT_LABEL} times a day. One search on this page uses up to 3. Decision calls share the count. The /check page and most hosted MCP calls have a separate count of ${KEYLESS_DAILY_MCP_LIMIT} a day. ${paidCheckRails().base !== null ? `Past ${KEYLESS_DAILY_CHECK_LIMIT_LABEL}, checking a URL that has a verdict costs ${overagePriceUsdcLabel()} USDC on Base over HTTP. Past ${KEYLESS_DAILY_MCP_LIMIT}, hosted MCP asks for an API key.` : "The counts start again at 00:00 UTC."}`
                : "Check URLs without a key."}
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
                  {paidChangeNotifyEnabled() ? <p>{sellerChangeAlertsLimitFor(id)} seller hosts watched</p> : null}
                </li>
              ))}
            </ul>
            <div className={s.scope}>
              {isStripeConfigured() ? <p>Pay for Pro or Scale by card. Pro also takes USDC, for 30 days without auto-renewal.</p> : null}
              {paidChangeNotifyEnabled() ? (
                <p>
                  Watched seller hosts:{" "}
                  <Link href="/watch" className={s.bodyLink}>
                    get an email
                  </Link>{" "}
                  when a payee or a delivery verdict changes.
                </p>
              ) : null}
              <p>Move to Pro or Scale when you need more keyed calls{paidChangeNotifyEnabled() ? " or more watched seller hosts" : ""}.</p>
              <p>API purchases are paid separately, from your own wallet to the seller.</p>
            </div>
            <p className={s.actions}>
              <Link href="/signup" className={s.btnQuiet}>
                Get a free API key
              </Link>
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
                <p>
                  {HOME_PROTECT_PROOF} <a href={HOME_PROTECT_PROOF_TX}>See the refund on Base</a>.
                </p>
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
              <p>{LP_PACKAGES}</p>
              <p className={s.links}>
                <Link href="/for/agent-developers">Agent developers</Link>
                <Link href="/for/wallets">Wallets</Link>
                <Link href="/for/operators">Operators</Link>
                <Link href="/connect">Connect</Link>
                <Link href="/updates">Updates</Link>
              </p>
              <p className={s.links}>
                {LEARN_LINKS.map((l) => (
                  <Link key={l.href} href={l.href}>
                    {l.label}
                  </Link>
                ))}
              </p>
            </details>
          </HomeDeveloper>
        </main>

        <footer className={s.footer}>
          <div>
            <p>vet402: All-in-one API buying for AI agents</p>
            <p>© {new Date().getFullYear()} vet402</p>
            <p>
              <HomeLivenessNote linkClassName={s.statusLink} />
            </p>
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
            <nav aria-label="Company" className={s.links}>
              {FOOT_LEGAL.map((f) => (
                <Link key={f.href} href={f.href}>
                  {f.label}
                </Link>
              ))}
              <a href="https://github.com/vet402/vet402" rel="noopener">
                GitHub
              </a>
              <a href="https://x.com/vet402_com" rel="noopener">
                X
              </a>
            </nav>
            <p>Paid seller plans do not change verdicts.</p>
            <p>{operatorRunByLine()}Figures on this page are measurements by vet402.</p>
          </div>
        </footer>
      </div>
    </div>
  );
}
