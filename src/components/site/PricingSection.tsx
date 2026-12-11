/**
 * PricingSection — Appendix A of the memo.
 *
 * Plan names, prices and limits come from the single source of truth
 * (src/lib/billing/plans.ts) instead of being hardcoded here, so this cannot
 * drift from what /dashboard/billing and Stripe actually charge.
 *
 * 2026-08-13 vet402: three price cards became one fact table. Cards of equal
 * weight are the category default and say nothing; a table lets the three
 * quotas be read against each other in one glance, with the digits in a
 * tabular column. The section keeps its `#pricing` id — the header nav and
 * external links point at it.
 *
 * 2026-11-29 U7: one comparison table lists every enforced limit per tier.
 */

import Link from "next/link";
import { ProUsdcOffer } from "@/components/site/ProUsdcOffer";
import TrackedLink from "@/components/site/TrackedLink";
import { TableScroll } from "@/components/site/TableScroll";
import { BILLING_PLANS, sellerChangeAlertsLimitFor } from "@/lib/billing/plans";
import { buttonClass } from "@/components/ui/Button";
import { keylessDailySentence } from "@/lib/api/keyless-limits";

const PLAN_ORDER = ["free", "pro", "scale"] as const;

type PlanId = (typeof PLAN_ORDER)[number];

const fmt = (n: number) => n.toLocaleString("en-US");

const SELLER_CHECK = "No key, not counted toward monthly quota";

function scoreHistoryLabel(plan: PlanId): string {
  return BILLING_PLANS[plan].historyApi ? "Available" : "Not available (403)";
}

/**
 * 2026-11-10 fair review: the home page shows the same table. The memo keeps its
 * appendix numbering ("A. Access tiers"). The home page passes its own title and
 * no number, so the memo heading does not leak onto the home page.
 */
export type PricingSectionProps = {
  /** Appendix number shown before the title. The memo passes "A.". */
  number?: string;
  title?: string;
  /** id of the heading, so the section can be named by aria-labelledby. */
  titleId?: string;
  className?: string;
  /** /pricing only. One line under the tier table for the planned seller plan. */
  sellerPlanLine?: boolean;
};

export function PricingSection({
  number,
  title = "Pricing",
  titleId = "pricing-title",
  className,
  sellerPlanLine = false,
}: PricingSectionProps = {}) {
  return (
    <section id="pricing" aria-labelledby={titleId} className={className ? `scroll-mt-24 ${className}` : "scroll-mt-24"}>
      <h2 id={titleId} className="sec-head">
        {number ? <span className="sec-no">{number}</span> : null}
        <span>{title}</span>
      </h2>
      {/* 2026-12-08 監査 r2 A−7: 冒頭は「有料で何が増えるか」。数は BILLING_PLANS から引き、実装にある上限だけを書く。 */}
      <p className="doc-p" data-testid="pricing-paid-adds">
        A paid plan adds more watched agents and wallets ({fmt(BILLING_PLANS.pro.watchlistLimit)} per key on Pro,{" "}
        {fmt(BILLING_PLANS.scale.watchlistLimit)} on Scale, against {fmt(BILLING_PLANS.free.watchlistLimit)} on Free), more
        webhook endpoints per key ({fmt(BILLING_PLANS.pro.webhookLimit)} and {fmt(BILLING_PLANS.scale.webhookLimit)}, against{" "}
        {fmt(BILLING_PLANS.free.webhookLimit)}), and the Score history API, which Free does not include. Each tier also
        raises the monthly score lookups shown in the table.
      </p>
      <p className="doc-p">
        The free tier is enough to wire a check into an x402 flow and see real results before committing to anything.
      </p>
      <p className="doc-p">
        Seller checks (<code className="text-brand-deep">/api/v1/check</code>) need no key and do not
        count against the monthly quota.
      </p>
      {keylessDailySentence() ? <p className="doc-p">{keylessDailySentence()}</p> : null}

      <TableScroll
        label="vet402 access tiers"
        className="hidden min-[800px]:block"
      >
        <table className="fact-table">
          <caption className="sr-only">vet402 access tiers and per-plan limits</caption>
          <thead>
            <tr>
              <th scope="col">
                <span className="sr-only">Limit</span>
              </th>
              {PLAN_ORDER.map((id) => (
                <th key={id} scope="col" className="num">
                  {BILLING_PLANS[id].name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Price</th>
              {PLAN_ORDER.map((id) => (
                <td key={id} className="num whitespace-nowrap text-brand-deep">
                  {BILLING_PLANS[id].priceLabel}
                </td>
              ))}
            </tr>
            <tr>
              <th scope="row">
                Seller check (<code className="text-brand-deep">/api/v1/check</code>)
              </th>
              {PLAN_ORDER.map((id) => (
                <td key={id}>{SELLER_CHECK}</td>
              ))}
            </tr>
            <tr>
              <th scope="row">Score lookups / month</th>
              {PLAN_ORDER.map((id) => (
                <td key={id} className="num whitespace-nowrap text-brand-deep">
                  {fmt(BILLING_PLANS[id].monthlyLimit)}
                </td>
              ))}
            </tr>
            <tr>
              <th scope="row">Webhook endpoints / key</th>
              {PLAN_ORDER.map((id) => (
                <td key={id} className="num whitespace-nowrap text-brand-deep">
                  {fmt(BILLING_PLANS[id].webhookLimit)}
                </td>
              ))}
            </tr>
            <tr>
              <th scope="row">Watchlist targets / key</th>
              {PLAN_ORDER.map((id) => (
                <td key={id} className="num whitespace-nowrap text-brand-deep">
                  {fmt(BILLING_PLANS[id].watchlistLimit)}
                </td>
              ))}
            </tr>
            <tr>
              <th scope="row">Seller host watches / key</th>
              {PLAN_ORDER.map((id) => (
                <td key={id} className="num whitespace-nowrap text-brand-deep">
                  {fmt(sellerChangeAlertsLimitFor(id))}
                </td>
              ))}
            </tr>
            <tr>
              <th scope="row">Score history API</th>
              {PLAN_ORDER.map((id) => (
                <td key={id}>{scoreHistoryLabel(id)}</td>
              ))}
            </tr>
          </tbody>
        </table>
      </TableScroll>

      <ul className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-3 min-[800px]:hidden">
        {PLAN_ORDER.map((id) => {
          const plan = BILLING_PLANS[id];
          return (
            <li
              key={id}
              className="flex flex-col border border-hair px-4 py-4 first:border-brand-deep sm:first:border-hair"
            >
              <h3 className="flex items-baseline justify-between gap-3 font-[family-name:var(--font-display)] text-[0.9375rem] font-semibold text-brand-deep">
                <span>{plan.name}</span>
                <span className="whitespace-nowrap tabular-nums">{plan.priceLabel}</span>
              </h3>
              <ul className="mt-3 space-y-1 text-[0.8125rem] text-brand">
                <li>{SELLER_CHECK}</li>
                <li className="text-brand-deep">{fmt(plan.monthlyLimit)} score lookups / month</li>
                <li className="text-brand-deep">
                  {fmt(plan.webhookLimit)} webhooks / key, {fmt(plan.watchlistLimit)} watchlist targets / key,{" "}
                  {fmt(sellerChangeAlertsLimitFor(id))} seller host watches / key
                </li>
                <li>Score history API: {scoreHistoryLabel(id)}</li>
              </ul>
            </li>
          );
        })}
      </ul>

      <ProUsdcOffer />

      {sellerPlanLine ? (
        <p className="doc-p mt-4">
          Seller plan, reservations open.{" "}
          <Link href="/sellers/plan" className="doc-link">
            $99/month per seller (planned)
          </Link>
        </p>
      ) : null}

      <div className="mt-7 space-y-2">
        <h3 className="font-[family-name:var(--font-display)] text-[0.9375rem] font-semibold text-brand-deep">
          Which plan fits
        </h3>
        <ul className="list-disc space-y-1 pl-5 text-[0.8125rem] text-brand">
          <li>Trying x402 in a side project or a hackathon → Free</li>
          <li>An agent in production that should hear about changes through webhooks → Pro</li>
          <li>A wallet, marketplace, or facilitator checking many sellers for its users → Scale</li>
        </ul>
      </div>

      <div className="mt-7">
        <TrackedLink
          href="/signup"
          event="pricing_cta_click"
          props={{ plan: "free" }}
          className={buttonClass({ size: "md" })}
        >
          Get API key
        </TrackedLink>
        <p className="doc-note mt-4">
          Paid tiers are upgraded from Billing once a key exists. No card is required to start.
          Already have a key?{" "}
          <Link href="/dashboard/billing" className="doc-link">
            Open Billing
          </Link>
          .
        </p>
      </div>
    </section>
  );
}