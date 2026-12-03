import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { breadcrumbJsonLd, pageMetadata, webPageJsonLd } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { TableScroll } from "@/components/site/TableScroll";
import { aggTierConfig, aggTierPurchasingOff } from "@/lib/observatory/agg-tier-config";
import { tierAggSchedulerEnabled } from "@/lib/observatory/tier-agg-scheduler";

/**
 * /commitments/aggregator-tier — まとめ役ティアの約束文書（2026-11-30・TEN_OUT_OF_TEN A-L2 R1・R2）。
 *
 * スケジューラーを変える前に公開する（受け入れ基準: 公開の日時がスケジューラー変更のコミットより前）。
 * 設定値はこのページの描画時に agg-tier-config.ts から読む。金額は書かない（Takeshi の承認の後に設定値で入る）。
 * 日本語の概要は docs/ja/commitments-aggregator-tier.md。
 */

export const PUBLISHED_ON = "2026-11-30";

const DESCRIPTION =
  "Which x402 sellers vet402 re-checks first for aggregators, the target intervals, and the budget caps behind them. Targets, not guarantees.";

export const metadata: Metadata = pageMetadata({
  title: "Aggregator tier commitment",
  description: DESCRIPTION,
  path: "/commitments/aggregator-tier",
});

export const dynamic = "force-dynamic";

function setting(value: number, unit: string): string {
  return value === 0 ? "0 (off)" : `${value.toLocaleString("en-US")} ${unit}`;
}

export default async function AggregatorTierCommitmentPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const config = aggTierConfig();
  const off = aggTierPurchasingOff(config);
  const schedulerOn = tierAggSchedulerEnabled();
  const readAt = new Date().toISOString();
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Aggregator tier commitment", path: "/commitments/aggregator-tier" },
  ]);
  const webPage = webPageJsonLd({
    name: "Aggregator tier commitment",
    description: DESCRIPTION,
    path: "/commitments/aggregator-tier",
  });
  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }} />
      <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(webPage) }} />
      <article className="sheet">
        <div className="page-meta">
          <div className="page-meta-col">
            <span>Published {PUBLISHED_ON}</span>
          </div>
          <div className="page-meta-col">
            <span>vet402</span>
            <span>
              <Link href="/observatory/methodology" className="underline">
                Methodology
              </Link>
              {" · "}
              <Link href="/integrity" className="underline">
                Integrity
              </Link>
            </span>
          </div>
        </div>

        <h1 className="page-title mt-8">Aggregator tier</h1>
        <div className="mt-8 flex flex-col gap-1 sm:flex-row sm:gap-0">
          <p className="shrink-0 text-brand-deep sm:w-[10ch]">Abstract</p>
          <p className="min-w-0 max-w-[62ch] text-brand">
            Aggregators list many x402 sellers and need the record on each one to be recent. This
            page says which sellers vet402 re-checks first for them, how often it aims to check, and
            the caps on what it spends to do so. It is published before the scheduler changes, so the
            change can be checked against it.
          </p>
        </div>

        <h2 className="sec-head">
          <span className="sec-no">1.</span>
          <span>Status</span>
        </h2>
        <p className="doc-p">
          {off
            ? "Not active yet. At least one setting below is 0, so this tier adds no purchases and no spend. The scheduler has not changed."
            : schedulerOn
              ? "Active with the settings below."
              : "The settings below are in place. The scheduler that reads them is not running yet, so this tier adds no purchases and no spend today."}{" "}
          Settings read at {readAt} (UTC).
        </p>
        <TableScroll label="Aggregator tier settings">
        <table className="fact-table">
          <caption className="sr-only">Aggregator tier settings and their current values</caption>
          <thead>
            <tr>
              <th scope="col">Setting</th>
              <th scope="col">Meaning</th>
              <th scope="col">Value</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><code>AGG_TIER_TOP_N</code></td>
              <td>Sellers taken from the top of the settlement index</td>
              <td>{setting(config.topN, "sellers")}</td>
            </tr>
            <tr>
              <td><code>L1_AGG_TARGET_INTERVAL_H</code></td>
              <td>Target time between paid checks (L1) of one seller</td>
              <td>{setting(config.targetIntervalH, "hours")}</td>
            </tr>
            <tr>
              <td><code>L1_AGG_DAILY_CAP_USDC</code></td>
              <td>Most this tier may spend in one UTC day</td>
              <td>{setting(config.dailyCapUsdc, "USDC")}</td>
            </tr>
            <tr>
              <td><code>L1_AGG_MAX_PRICE_PER_CALL_USDC</code></td>
              <td>Highest price paid for one call</td>
              <td>{setting(config.maxPricePerCallUsdc, "USDC")}</td>
            </tr>
          </tbody>
        </table>
        </TableScroll>
        <p className="doc-p">
          The amounts are set by the owner. Until the owner approves them they stay at 0. The shared
          cap on paid checks per UTC day is unchanged, and this tier sits inside it.
        </p>

        <h2 className="sec-head">
          <span className="sec-no">2.</span>
          <span>Which sellers are in the tier</span>
        </h2>
        <ol className="doc-p list-decimal space-y-2 pl-6">
          <li>
            The top <code>AGG_TIER_TOP_N</code> sellers in the settlement index over the last 30 days,
            ranked by on-chain amount received and by distinct payers.
          </li>
          <li>Sellers on an API key watchlist or with a registered webhook.</li>
          <li>A catalog named by an aggregator under a data contract.</li>
        </ol>
        <p className="doc-p">
          A seller is in the tier for what it is, not for who it is. The list of sellers in the tier is
          not published as a ranking, and no seller is named here as a bad example.
        </p>

        <h2 className="sec-head">
          <span className="sec-no">3.</span>
          <span>Target intervals</span>
        </h2>
        <ul className="doc-p list-disc space-y-2 pl-6">
          <li>
            Free check (L0, an unpaid request that reads the 402 answer): 30 minutes, once the tiered
            probe ships. Today the catalog shares one queue.
          </li>
          <li>
            Paid check (L1, a real purchase): <code>L1_AGG_TARGET_INTERVAL_H</code> hours, now{" "}
            {setting(config.targetIntervalH, "hours")}.
          </li>
        </ul>

        <h2 className="sec-head">
          <span className="sec-no">4.</span>
          <span>Budget and what happens at the cap</span>
        </h2>
        <p className="doc-p">
          Paid checks for this tier stop for the day when that day&apos;s cap is reached. They stop in
          priority order, so the sellers with the most recent payment volume are checked first. The
          number of checks skipped at the cap will be published with the tier&apos;s figures. A call priced
          above the per-call cap is not bought.
        </p>
        <p className="doc-p">
          Expected spend per day is the sum, over the sellers in the tier, of the call price times the
          calls per day, where calls per day is 24 divided by <code>L1_AGG_TARGET_INTERVAL_H</code>. The
          owner sees this estimate, worked from live prices, before approving any amount.
        </p>

        <h2 className="sec-head">
          <span className="sec-no">5.</span>
          <span>Targets, not guarantees</span>
        </h2>
        <p className="doc-p">
          These intervals are service level objectives. vet402 measures sellers. It does not insure
          payments, and no money is paid out when a target is missed. A record that is older than its
          target says so, with its age.
        </p>

        <h2 className="sec-head">
          <span className="sec-no">6.</span>
          <span>How to check</span>
        </h2>
        <p className="doc-p">
          The tier&apos;s own figures (share of sellers checked within the target, checks skipped at the cap)
          will be served, signed, at <code>/api/v1/observatory/freshness</code>. Until that ships, the
          measurement age of each endpoint is in <code>measurementAge</code> on{" "}
          <code>/api/v1/observatory/state</code>. Changes to this page are listed on{" "}
          <Link href="/corrections" className="underline">
            /corrections
          </Link>{" "}
          and in the repository history.
        </p>
      </article>
    </main>
  );
}
