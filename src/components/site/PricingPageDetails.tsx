import Link from "next/link";
import { BILLING_PLANS } from "@/lib/billing/plans";
import { MAX_OBSERVATORY_WATCH_CLAIMS_PER_KEY } from "@/lib/billing/key-feature-limits";
import { keylessDecisionPerMinute, keylessResolvePerMinute } from "@/lib/api/keyless-limits";
import { KEYLESS_DAILY_CHECK_LIMIT_LABEL, KEYLESS_DAILY_MCP_LIMIT, keylessDailyEnabled, overagePriceUsdcLabel } from "@/lib/keyless-daily/config";
import { paidCheckRails } from "@/lib/paid-check/config";

const PLAN_ORDER = ["free", "pro", "scale"] as const;
const fmt = (n: number) => n.toLocaleString("en-US");

export function PricingPageDetails() {
  const freeLimit = fmt(BILLING_PLANS.free.monthlyLimit);
  return (
    <div className="mt-10 space-y-8 text-[0.8125rem] text-brand">
      <section className="space-y-2" aria-labelledby="pricing-quota">
        <h2 id="pricing-quota" className="sec-head">
          How the monthly keyed-call quota works
        </h2>
        <p className="doc-p">
          The monthly number is one cap for the account, shared across its API keys. The counter resets at 00:00 UTC on the
          first day of each calendar month. Unused units do not roll over. Responses that spend units carry{" "}
          <code className="text-brand-deep">X-RateLimit-Used</code>.
        </p>
        {keylessDailyEnabled() ? (
          <p className="doc-p" id="pricing-keyed-daily">
            On the Free plan, the first {KEYLESS_DAILY_CHECK_LIMIT_LABEL} decision calls per account each UTC day are free and
            spend no unit. Decision calls after those spend one unit each. The keys of an account share this count.
          </p>
        ) : null}
        <p className="doc-p">These calls spend one unit when the request carries a valid API key:</p>
        <ul className="list-disc space-y-1 pl-5 text-brand-deep">
          <li>
            Keyed <code>GET /api/v1/resources/{"{resourceId}"}/decision</code>
          </li>
          <li>
            Keyed <code>GET /api/v1/decision</code>. A response that is not a verdict is credited back.
          </li>
          <li>
            <code>POST /api/v1/webhooks</code> when creating an endpoint. Listing webhooks does not spend a unit.
          </li>
          <li>
            <code>POST /api/v1/watchlist</code> when adding a target. Listing the watchlist does not spend a unit.
          </li>
          <li>
            <code>POST /api/v1/watchlist/sellers</code>: one unit per host
          </li>
          <li>
            <code>GET /api/v1/agents/{"{agentId}"}/history</code> on Pro or Scale
          </li>
          <li>
            <code>GET /api/v1/payees/{"{address}"}/verdict-fast</code>
          </li>
          <li>
            <code>GET /api/v1/payees/{"{address}"}/history-flags</code>
          </li>
          <li>
            <code>GET /api/v1/graph/payto/{"{address}"}</code>
          </li>
          <li>
            <code>GET</code>, <code>POST</code>, and <code>DELETE /api/v1/observatory/watch</code>
          </li>
          <li>
            <code>POST /api/v1/payments/x402</code>
          </li>
          <li>
            <code>POST /api/v1/events/{"{trustEventId}"}/outcome</code>
          </li>
        </ul>
        <p className="doc-p">
          <code className="text-brand-deep">POST /api/v1/check/batch</code> spends one unit per URL the body accepts.
          Retired agent, wallet, and payee score routes still spend this cap when called with a key, and a batch of them
          spends one unit per target. Those routes are not the integration path. Use the decision route.
        </p>
        <p className="doc-p">
          Score history (<code className="text-brand-deep">GET /api/v1/agents/{"{agentId}"}/history</code>) requires Pro or
          Scale. Free receives <code className="text-brand-deep">403</code> on that path.
        </p>
      </section>

      <section className="space-y-2" aria-labelledby="pricing-keyless">
        <h2 id="pricing-keyless" className="sec-head">
          Keyless seller checks
        </h2>
        <p className="doc-p">
          Seller checks at <code className="text-brand-deep">GET /api/v1/check</code> need no API key and do not spend the monthly
          score quota. Requests without a key to{" "}
          <code className="text-brand-deep">/api/v1/resources/{"{resourceId}"}/decision</code> and{" "}
          <code className="text-brand-deep">/api/v1/resolve</code> also do not spend that quota. They are limited per IP instead
          (while keyless reads are available, <code className="text-brand-deep">/decision</code> allows{" "}
          {keylessDecisionPerMinute()} requests a minute per IP and <code className="text-brand-deep">/resolve</code> allows{" "}
          {keylessResolvePerMinute()}).
        </p>
        {/* 2026-12-14: 鍵なしの日の上限。数と値段は keyless-daily/config.ts から作る。旗が閉じていれば出さない。 */}
        {keylessDailyEnabled() ? (
          <p className="doc-p" id="pricing-keyless-daily">
            Without a key, <code className="text-brand-deep">GET /api/v1/check</code> shares a daily limit with the
            decision routes: the first {KEYLESS_DAILY_CHECK_LIMIT_LABEL} calls from one IP each UTC day are free. After those, a URL
            vet402 has no verdict for still gets the free answer, and for a URL with a verdict{" "}
            <code className="text-brand-deep">/api/v1/check</code> answers{" "}
            {paidCheckRails().base !== null ? (
              <>
                <code className="text-brand-deep">402</code> with a one-time price of {overagePriceUsdcLabel()} USDC on Base
                over x402.
              </>
            ) : (
              <>
                <code className="text-brand-deep">429</code> until 00:00 UTC.
              </>
            )}{" "}
            Calls with a free API key are not under this limit.
          </p>
        ) : null}
        {keylessDailyEnabled() ? (
          <p className="doc-p" id="pricing-keyless-daily-mcp">
            The /check page and the MCP tools (every tool except check_x402_seller) have a separate daily limit without a
            key: the first {KEYLESS_DAILY_MCP_LIMIT} from one IP each UTC day are free. After those, the page shows no
            record until 00:00 UTC and the tools need an API key.
          </p>
        ) : null}
      </section>

      <section className="space-y-2" aria-labelledby="pricing-key-limits">
        <h2 id="pricing-key-limits" className="sec-head">
          Per-key limits (today)
        </h2>
        <p className="doc-p">
          Webhook and watchlist caps differ by plan. The API enforces the numbers in the table above when a webhook or a watch is created.
        </p>
        <ul className="list-disc space-y-1 pl-5 text-brand-deep">
          {PLAN_ORDER.map((id) => {
            const plan = BILLING_PLANS[id];
            return (
              <li key={id}>
                {plan.name}: {fmt(plan.webhookLimit)} webhook endpoints and {fmt(plan.watchlistLimit)} watchlist targets per key
              </li>
            );
          })}
          <li>Observatory payee-wallet claims (delist alerts): {MAX_OBSERVATORY_WATCH_CLAIMS_PER_KEY} wallets per key</li>
        </ul>
      </section>

      <section className="space-y-2" aria-labelledby="pricing-commitments">
        <h2 id="pricing-commitments" className="sec-head">
          Pricing and commitments
        </h2>
        <p className="doc-p">
          The plan prices and quotas in the table above are billing limits. They do not change vet402&apos;s
          published commitment documents (cadence caps, fairness rules, and what vet402 does not guarantee).
          See the{" "}
          <Link href="/commitments" className="doc-link">
            commitments
          </Link>{" "}
          page for those documents and how they relate to what a paid tier buys.
        </p>
      </section>

      <section className="space-y-2" aria-labelledby="pricing-integrity">
        <h2 id="pricing-integrity" className="sec-head">
          A result is not for sale
        </h2>
        <p className="doc-p">
          Pro and Scale raise the monthly keyed-call cap and the webhook and watchlist caps, and add score
          history. They do not change how vet402 measures sellers, how often vet402 buys on the public
          record, or how results are published or corrected. A seller plan is a separate purchase for one
          host, and it does change how often: that host&apos;s re-test requests are read first, and vet402
          queues a paid test about once a week while the public record shows no purchase of that host from
          the last seven days. It does not change the rules, the verdict, or whether a result is published.
          See the{" "}
          <Link href="/integrity" className="doc-link">
            Integrity Terms
          </Link>
          .
        </p>
      </section>

      <section className="space-y-2" aria-labelledby="pricing-billing">
        <h2 id="pricing-billing" className="sec-head">
          Billing, tax, and refunds
        </h2>
        <p className="doc-p">
          vet402 is in beta. API and dashboard access are best-effort. There is no uptime SLA or response-time commitment on support
          mail. See <Link href="/docs/api#availability" className="doc-link">Availability</Link> in the API docs.
        </p>
        <p className="doc-p">
          Paid plans bill through Stripe in US dollars after an API key exists. The price shown on Billing when checkout completes is
          the full charge. Japan consumption tax is not added on checkout. vet402 operates as a consumption-tax-exempt sole
          proprietorship in Japan and is not registered as a qualified invoice issuer. Qualified invoices cannot be issued.
          Subscriptions renew monthly in advance until cancelled. Unused score lookups and unused time on a cancelled period are not
          refunded except where the law requires it. Details are in{" "}
          <Link href="/legal/terms#paid-subscriptions" className="doc-link">
            Terms section 16
          </Link>{" "}
          and the <Link href="/legal/notice#commercial-transactions" className="doc-link">Legal Notice</Link>.
        </p>
        <p className="doc-note">
          Free tier today: {freeLimit} keyed calls a month at {BILLING_PLANS.free.priceLabel}. Pro and Scale prices in the table above
          come from the same plan definitions Billing uses.
        </p>
      </section>
    </div>
  );
}